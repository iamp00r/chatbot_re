-- 기억을 쓴다 테스트 (M2 묶음 B): 검색 재료(화자가 아는 기억만), 줄거리 고치기·잠금·잠금 풀기,
-- 되감기 때 요약 되돌리기(스냅샷), 이번 답에 쓰인 기억(memory_items), 권한
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'memory-use-a@example.com'),
  ('00000000-0000-0000-0000-0000000000e2', 'memory-use-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000e1', '에이'),
  ('00000000-0000-0000-0000-0000000000e2', '비');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e1', '시계탑',
   E'{{narrator}}: 축제 전날.\n{{char}}: 왔구나.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-0000000000e1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);
create temp table t_room as
  select public.start_room('b0000000-0000-0000-0000-0000000000e1', null) as id;
reset role;

-- 서버(파이프라인)가 쓰는 것처럼: 메시지 3~10, 기억 3개(모두 앎 / 리아만 / 나만), 관계 1개
do $$
declare
  v_room uuid := (select id from t_room);
  v_ria uuid;
  v_me uuid;
  v_m uuid;
begin
  select id into v_ria from public.mem_nodes where room_id = v_room and kind = 'character';
  select id into v_me from public.mem_nodes where room_id = v_room and kind = 'user';
  for i in 3..10 loop
    insert into public.messages (room_id, seq, role, character_id, content)
    values (v_room, i, case when i % 2 = 0 then 'user' else 'character' end,
            case when i % 2 = 0 then null else 'a0000000-0000-0000-0000-0000000000e1'::uuid end, '말 ' || i);
  end loop;
  update public.rooms set next_seq = 11 where id = v_room;

  insert into public.memories (id, room_id, content, kind, importance, knowledge, origin, source_seqs)
  values ('f0000000-0000-0000-0000-0000000000e1', v_room, '축제는 내일이다', 'fact', 3, 'everyone', 'auto', '{4}');
  insert into public.memories (id, room_id, content, kind, importance, knowledge, origin, source_seqs)
  values ('f0000000-0000-0000-0000-0000000000e2', v_room, '리아는 선물을 숨겼다', 'secret', 5, 'scoped', 'auto', '{5}');
  insert into public.memory_knowers (memory_id, node_id) values ('f0000000-0000-0000-0000-0000000000e2', v_ria);
  insert into public.memory_subjects (memory_id, node_id) values ('f0000000-0000-0000-0000-0000000000e2', v_ria);
  insert into public.memories (id, room_id, content, kind, importance, knowledge, origin, source_seqs)
  values ('f0000000-0000-0000-0000-0000000000e3', v_room, '나는 속으로 떠날 생각을 했다', 'secret', 4, 'scoped', 'auto', '{6}');
  insert into public.memory_knowers (memory_id, node_id) values ('f0000000-0000-0000-0000-0000000000e3', v_me);
  insert into public.mem_edges (id, room_id, src, dst, relation, affinity, origin)
  values ('f1000000-0000-0000-0000-0000000000e1', v_room, v_ria, v_me, '소꿉친구', 40, 'auto');

  -- 요약 스냅샷 두 개(5번·9번까지)와 지금 요약, 진행 중인 요약 작업
  insert into public.room_summaries (room_id, upto_seq, text) values (v_room, 5, '요약 A'), (v_room, 9, '요약 B');
  update public.rooms set summary = '요약 B', summary_upto_seq = 9 where id = v_room;
  insert into public.memory_jobs (room_id, kind, from_seq, to_seq) values (v_room, 'summarize', 10, 10);
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);

-- ── 검색 재료: 화자(리아)가 아는 기억만, 관계·노드·줄거리 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
  v_ids text[];
begin
  v := public.room_memory_for_prompt(v_room, 'a0000000-0000-0000-0000-0000000000e1');
  if v->>'speakerNodeId' is null or v->>'userNodeId' is null then
    raise exception '화자·사용자 노드 id가 있어야 함: %', v;
  end if;
  select array_agg(x->>'content' order by x->>'content' collate "C") into v_ids from jsonb_array_elements(v->'memories') x;
  if v_ids <> array['리아는 선물을 숨겼다', '축제는 내일이다'] then
    raise exception '리아가 아는 기억(모두 앎 + 리아만)만 와야 함: %', v_ids;
  end if;
  if jsonb_array_length(v->'edges') <> 1 or v->>'summary' <> '요약 B' then
    raise exception '관계 1개, 줄거리: %', v;
  end if;
  if (select (x->'subjects')->>0 from jsonb_array_elements(v->'memories') x where x->>'content' = '리아는 선물을 숨겼다')
     <> v->>'speakerNodeId' then
    raise exception '기억의 주제 노드 id';
  end if;
  raise notice 'ok 검색 재료: 화자가 아는 기억만';
end $$;

-- ── 이번 답에 쓰인 기억: 넣은 순서대로, 관계는 이름과 함께 ──
do $$
declare
  v jsonb := public.memory_items((select id from t_room),
    array['f0000000-0000-0000-0000-0000000000e2', 'f0000000-0000-0000-0000-0000000000e1']::uuid[],
    array['f1000000-0000-0000-0000-0000000000e1']::uuid[]);
begin
  if v->'memories'->0->>'content' <> '리아는 선물을 숨겼다' or v->'memories'->1->>'content' <> '축제는 내일이다' then
    raise exception '넣은 순서 그대로: %', v;
  end if;
  if v->'edges'->0->>'srcName' <> '리아' or v->'edges'->0->>'relation' <> '소꿉친구' then
    raise exception '관계는 이름과 함께: %', v;
  end if;
  raise notice 'ok 쓰인 기억: 순서·이름';
end $$;

-- ── 되감기(7) → 요약이 5번 스냅샷으로, 9번 스냅샷 삭제, 요약 작업 취소 ──
do $$
declare
  v_room uuid := (select id from t_room);
  r record;
begin
  perform public.rewind_room(v_room, 7);
  select summary, summary_upto_seq, summary_proposal into r from public.rooms where id = v_room;
  if r.summary <> '요약 A' or r.summary_upto_seq <> 5 or r.summary_proposal is not null then
    raise exception '요약 A·5로 되돌아가야 함: %', r;
  end if;
  if (select count(*) from public.room_summaries where room_id = v_room) <> 1 then
    raise exception '7 뒤의 스냅샷은 지워야 함';
  end if;
  if exists (select 1 from public.memory_jobs where room_id = v_room and kind = 'summarize' and status <> 'canceled') then
    raise exception '진행 중인 요약 작업은 취소';
  end if;
  -- 스냅샷보다 뒤로 되감지 않으면 그대로(5 이후 되감기: 6)
  perform public.rewind_room(v_room, 6);
  if (select summary from public.rooms where id = v_room) <> '요약 A' then
    raise exception '요약 범위 뒤의 되감기는 요약을 바꾸지 않음';
  end if;
  raise notice 'ok 되감기: 요약 스냅샷으로 되돌림';
end $$;

-- ── 줄거리 고치기 → 잠금, 800자 제한, 잠긴 요약은 되감아도 그대로(제안만 되돌림), 잠금 풀기 ──
do $$
declare
  v_room uuid := (select id from t_room);
  r record;
begin
  perform public.set_room_summary(v_room, '  내가 고친 줄거리  ');
  select summary, summary_locked into r from public.rooms where id = v_room;
  if r.summary <> '내가 고친 줄거리' or not r.summary_locked then
    raise exception '고치면 다듬어 저장하고 잠김: %', r;
  end if;
  begin
    perform public.set_room_summary(v_room, repeat('가', 801));
    raise exception '801자는 거부해야 함';
  exception when sqlstate '22001' then null;
  end;
  raise notice 'ok 줄거리 고치기: 잠금·800자';
end $$;

reset role;
-- 잠긴 동안 AI 요약이 제안으로 쌓였다고 치고(서버), 되감기로 제안이 스냅샷으로 되돌아가는지
update public.rooms set summary_proposal = '제안 C', summary_upto_seq = 6 where id = (select id from t_room);
insert into public.room_summaries (room_id, upto_seq, text) values ((select id from t_room), 6, '제안 C');
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);

do $$
declare
  v_room uuid := (select id from t_room);
  r record;
begin
  perform public.rewind_room(v_room, 5);
  select summary, summary_proposal, summary_upto_seq into r from public.rooms where id = v_room;
  if r.summary <> '내가 고친 줄거리' or r.summary_proposal <> '요약 A' or r.summary_upto_seq <> 5 then
    raise exception '잠긴 요약은 그대로, 제안만 5번 스냅샷으로: %', r;
  end if;
  perform public.unlock_room_summary(v_room);
  select summary, summary_proposal, summary_locked into r from public.rooms where id = v_room;
  if r.summary <> '요약 A' or r.summary_proposal is not null or r.summary_locked then
    raise exception '잠금을 풀면 제안이 적용: %', r;
  end if;
  raise notice 'ok 잠긴 요약: 되감기·잠금 풀기';
end $$;

-- ── 남의 방: 검색 재료·쓰인 기억은 비고, 고치기는 거부 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
begin
  if public.room_memory_for_prompt(v_room, 'a0000000-0000-0000-0000-0000000000e1') is not null then
    raise exception '남의 방 검색 재료는 null';
  end if;
  v := public.memory_items(v_room, array['f0000000-0000-0000-0000-0000000000e1']::uuid[], '{}');
  if jsonb_array_length(v->'memories') <> 0 then
    raise exception '남의 방 기억은 보이지 않아야 함';
  end if;
  begin
    perform public.set_room_summary(v_room, '해킹');
    raise exception '남의 방 줄거리는 고칠 수 없어야 함';
  exception when sqlstate 'P0002' then null;
  end;
  begin
    perform public.unlock_room_summary(v_room);
    raise exception '남의 방 잠금은 풀 수 없어야 함';
  exception when sqlstate 'P0002' then null;
  end;
  raise notice 'ok 권한: 남의 방';
end $$;

-- ── 길이 제약: 서버가 쓰더라도 800자를 넘길 수 없다 ──
reset role;
do $$
begin
  begin
    update public.rooms set summary = repeat('가', 801) where id = (select id from t_room);
    raise exception '800자 넘는 요약은 제약이 막아야 함';
  exception when check_violation then null;
  end;
  raise notice 'ok 요약 길이 제약';
end $$;

rollback;
