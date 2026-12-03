-- 보고 고친다 테스트 (M2 묶음 C1): 표에서 추가·고치기 → 잠금, 지우기·되살리기, AI 제안 수락·거절,
-- 되감기 때 제안 거두기·사용자가 지운 항목 때문에 옛 기억이 되살아나지 않음, 여기서 갈라 시작, 표 데이터, 권한
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000f1', 'memory-edit-a@example.com'),
  ('00000000-0000-0000-0000-0000000000f2', 'memory-edit-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000f1', '에이'),
  ('00000000-0000-0000-0000-0000000000f2', '비');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f1', '시계탑',
   E'{{narrator}}: 축제 전날.\n{{char}}: 왔구나.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000f1', 'a0000000-0000-0000-0000-0000000000f1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","role":"authenticated"}', true);
create temp table t_room as
  select public.start_room('b0000000-0000-0000-0000-0000000000f1', null) as id;
reset role;

-- 서버(파이프라인)가 쓴 것처럼: 메시지 3~12, 자동 기억 셋, 관계 하나, 추출 작업 두 개와 제안
create temp table t_ids (k text primary key, id uuid);
grant all on t_ids to authenticated;
do $$
declare
  v_room uuid := (select id from t_room);
  v_ria uuid;
  v_me uuid;
  v_job1 uuid;
  v_job2 uuid;
begin
  select id into v_ria from public.mem_nodes where room_id = v_room and kind = 'character';
  select id into v_me from public.mem_nodes where room_id = v_room and kind = 'user';
  insert into t_ids values ('ria', v_ria), ('me', v_me);
  for i in 3..12 loop
    insert into public.messages (room_id, seq, role, character_id, content)
    values (v_room, i, case when i % 2 = 0 then 'user' else 'character' end,
            case when i % 2 = 0 then null else 'a0000000-0000-0000-0000-0000000000f1'::uuid end, '말 ' || i);
  end loop;
  -- 9번에 다시 생성 후보(고르지 않은 답) — 갈라 시작에 복사되면 안 됨
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content)
  values (v_room, 9, 1, false, 'character', 'a0000000-0000-0000-0000-0000000000f1', '안 고른 답');
  update public.rooms set next_seq = 13, extracted_upto_seq = 12 where id = v_room;

  insert into public.memories (id, room_id, content, kind, importance, knowledge, origin, source_seqs)
  values ('f0000000-0000-0000-0000-0000000000f1', v_room, '축제는 내일이다', 'fact', 3, 'everyone', 'auto', '{4}'),
         ('f0000000-0000-0000-0000-0000000000f2', v_room, '리아는 선물을 숨겼다', 'secret', 5, 'scoped', 'auto', '{5}'),
         ('f0000000-0000-0000-0000-0000000000f3', v_room, '리아는 시계탑에 갔다', 'event', 4, 'everyone', 'auto', '{11}');
  insert into public.memory_subjects (memory_id, node_id) values
    ('f0000000-0000-0000-0000-0000000000f1', v_ria), ('f0000000-0000-0000-0000-0000000000f2', v_ria),
    ('f0000000-0000-0000-0000-0000000000f3', v_ria);
  insert into public.memory_knowers (memory_id, node_id) values ('f0000000-0000-0000-0000-0000000000f2', v_ria);
  -- 4번 기억(f1)을 10번 기억(f4)이 대체했다
  insert into public.memories (id, room_id, content, kind, importance, knowledge, origin, source_seqs)
  values ('f0000000-0000-0000-0000-0000000000f4', v_room, '축제는 오늘이다', 'fact', 3, 'everyone', 'auto', '{10}');
  insert into public.memory_subjects (memory_id, node_id) values ('f0000000-0000-0000-0000-0000000000f4', v_ria);
  update public.memories set status = 'superseded', superseded_by = 'f0000000-0000-0000-0000-0000000000f4'
   where id = 'f0000000-0000-0000-0000-0000000000f1';
  insert into public.mem_edges (id, room_id, src, dst, relation, affinity, origin, locked, source_seqs)
  values ('f1000000-0000-0000-0000-0000000000f1', v_room, v_ria, v_me, '소꿉친구', 40, 'auto', true, '{5}');

  insert into public.memory_jobs (id, room_id, kind, from_seq, to_seq, status)
  values (gen_random_uuid(), v_room, 'extract', 3, 8, 'done') returning id into v_job1;
  insert into public.memory_jobs (id, room_id, kind, from_seq, to_seq, status)
  values (gen_random_uuid(), v_room, 'extract', 9, 12, 'done') returning id into v_job2;
  insert into public.memory_ops (room_id, job_id, actor, op, target_table, target_id, after, status) values
    (v_room, v_job1, 'auto', 'update_edge', 'mem_edges', 'f1000000-0000-0000-0000-0000000000f1',
     '{"relation":"연인","description":"고백했다","affinity":70,"sourceSeqs":[7]}', 'proposed'),
    (v_room, v_job2, 'auto', 'invalidate', 'mem_edges', 'f1000000-0000-0000-0000-0000000000f1',
     '{"reason":"다툼"}', 'proposed');
  insert into public.room_summaries (room_id, upto_seq, text) values (v_room, 6, '요약 6'), (v_room, 12, '요약 12');
  update public.rooms set summary = '요약 12', summary_upto_seq = 12 where id = v_room;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","role":"authenticated"}', true);

-- ── 고치기 → 잠금, 기록(actor=user), 주어진 칸만 ──
do $$
declare
  v_room uuid := (select id from t_room);
  r record;
begin
  perform public.save_memory_item(v_room, 'memories', 'f0000000-0000-0000-0000-0000000000f2',
                                  '{"content":"  리아는 목도리를 숨겼다 ","importance":4}');
  select content, importance, kind, locked, origin, knowledge into r
    from public.memories where id = 'f0000000-0000-0000-0000-0000000000f2';
  if r.content <> '리아는 목도리를 숨겼다' or r.importance <> 4 or r.kind <> 'secret' or not r.locked
     or r.origin <> 'auto' or r.knowledge <> 'scoped' then
    raise exception '고친 칸만 바뀌고 잠김: %', r;
  end if;
  if not exists (select 1 from public.memory_ops where room_id = v_room and actor = 'user' and op = 'user_edit'
                  and target_id = 'f0000000-0000-0000-0000-0000000000f2' and before->>'content' = '리아는 선물을 숨겼다') then
    raise exception '고치기는 memory_ops에 before와 함께';
  end if;
  begin
    perform public.save_memory_item(v_room, 'memories', 'f0000000-0000-0000-0000-0000000000f2', '{"importance":9}');
    raise exception '중요도 9는 거부';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.save_memory_item(v_room, 'memories', 'f0000000-0000-0000-0000-0000000000f2', '{"knowers":[]}');
    raise exception '아는 사람이 없는 scoped 기억은 거부';
  exception when sqlstate '22023' then null;
  end;
  raise notice 'ok 고치기: 잠금·기록·검사';
end $$;

-- ── 추가: 인물·관계·기억, 직접(user)·잠금, 이름 중복·"나 → 누구" 호감도 없음 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_node uuid;
  v_edge uuid;
  v_mem uuid;
  r record;
begin
  v_node := public.save_memory_item(v_room, 'mem_nodes', null,
    '{"name":"도윤","kind":"npc","summary":"서점 주인","aliases":["도윤 씨"],"attributes":{"나이":"30"}}');
  insert into t_ids values ('doyun', v_node);
  select origin, locked, kind, attributes->>'나이' as age into r from public.mem_nodes where id = v_node;
  if r.origin <> 'user' or not r.locked or r.kind <> 'npc' or r.age <> '30' then
    raise exception '추가한 인물: %', r;
  end if;
  begin
    perform public.save_memory_item(v_room, 'mem_nodes', null, '{"name":" 도 윤 "}');
    raise exception '같은 이름(공백 무시)은 거부';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.save_memory_item(v_room, 'mem_nodes', (select id from t_ids where k = 'ria'), '{"kind":"npc"}');
    raise exception '캐릭터 종류는 못 바꿈';
  exception when sqlstate '22023' then null;
  end;

  v_edge := public.save_memory_item(v_room, 'mem_edges', null,
    jsonb_build_object('src', (select id from t_ids where k = 'me'), 'dst', v_node, 'relation', '단골', 'affinity', 50));
  if (select affinity from public.mem_edges where id = v_edge) is not null then
    raise exception '"나 → 누구"는 호감도 없음';
  end if;
  begin
    perform public.save_memory_item(v_room, 'mem_edges', null,
      jsonb_build_object('src', (select id from t_ids where k = 'me'), 'dst', v_node, 'relation', '친구'));
    raise exception '같은 방향 관계 둘은 거부';
  exception when sqlstate '22023' then null;
  end;

  v_mem := public.save_memory_item(v_room, 'memories', null,
    jsonb_build_object('content', '도윤은 리아의 비밀을 안다', 'kind', 'secret', 'knowledge', 'scoped',
                       'subjects', jsonb_build_array(v_node), 'knowers', jsonb_build_array(v_node), 'pinned', true));
  select origin, locked, pinned, (select count(*) from public.memory_knowers where memory_id = v_mem) as k into r
    from public.memories where id = v_mem;
  if r.origin <> 'user' or not r.locked or not r.pinned or r.k <> 1 then
    raise exception '추가한 기억: %', r;
  end if;
  begin
    perform public.save_memory_item(v_room, 'memories', null,
      jsonb_build_object('content', '장소가 아는 일', 'subjects', jsonb_build_array(v_node),
                         'knowledge', 'scoped', 'knowers', jsonb_build_array(gen_random_uuid())));
    raise exception '없는 아는 사람은 거부';
  exception when sqlstate '22023' then null;
  end;
  raise notice 'ok 추가: 인물·관계·기억';
end $$;

-- ── 지우기·되살리기·잠금: 인물을 지우면 그 관계도, 캐릭터는 못 지움 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_node uuid := (select id from t_ids where k = 'doyun');
begin
  perform public.set_memory_item_state(v_room, 'mem_nodes', v_node, 'delete');
  if (select status from public.mem_nodes where id = v_node) <> 'invalidated'
     or exists (select 1 from public.mem_edges where room_id = v_room and dst = v_node and status = 'active') then
    raise exception '인물과 그 관계가 무효';
  end if;
  begin
    perform public.set_memory_item_state(v_room, 'mem_nodes', (select id from t_ids where k = 'ria'), 'delete');
    raise exception '캐릭터는 못 지움';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.set_memory_item_state(v_room, 'mem_edges',
      (select id from public.mem_edges where room_id = v_room and dst = v_node), 'restore');
    raise exception '인물이 지워진 관계는 못 되살림';
  exception when sqlstate '22023' then null;
  end;
  perform public.set_memory_item_state(v_room, 'mem_nodes', v_node, 'restore');
  perform public.set_memory_item_state(v_room, 'mem_edges',
    (select id from public.mem_edges where room_id = v_room and dst = v_node), 'restore');
  if (select status from public.mem_nodes where id = v_node) <> 'active' then
    raise exception '되살리기';
  end if;
  perform public.set_memory_item_state(v_room, 'mem_nodes', v_node, 'unlock');
  if (select locked from public.mem_nodes where id = v_node) then
    raise exception '잠금 풀기';
  end if;
  raise notice 'ok 지우기·되살리기·잠금';
end $$;

-- ── 표 데이터: 제안 목록, 지운 항목·대체된 항목, 강조 ──
do $$
declare
  v jsonb := public.room_memory_view((select id from t_room), 0);
begin
  if jsonb_array_length(v->'proposals') <> 2 then
    raise exception '제안 2개: %', v->'proposals';
  end if;
  if not exists (select 1 from jsonb_array_elements(v->'memories') x
                  where x->>'id' = 'f0000000-0000-0000-0000-0000000000f1' and x->>'status' = 'superseded') then
    raise exception '대체된 기억도 보여야 함';
  end if;
  if not (v->'highlightIds' @> '["f1000000-0000-0000-0000-0000000000f1"]') then
    raise exception '자동 추출이 건드린 항목은 강조: %', v->'highlightIds';
  end if;
  if (v->>'latestOpId')::bigint < 1 then
    raise exception '마지막 기록 번호';
  end if;
  raise notice 'ok 표 데이터';
end $$;

-- ── 제안 수락: 잠긴 관계에 적용, 잠금 유지, 기록 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_op bigint := (select id from public.memory_ops where room_id = v_room and op = 'update_edge' and status = 'proposed');
  r record;
begin
  perform public.resolve_memory_proposal(v_room, v_op, true);
  select relation, affinity, locked, source_seqs into r from public.mem_edges where id = 'f1000000-0000-0000-0000-0000000000f1';
  if r.relation <> '연인' or r.affinity <> 70 or not r.locked or r.source_seqs <> '{5,7}' then
    raise exception '제안 적용: %', r;
  end if;
  if (select status from public.memory_ops where id = v_op) <> 'applied'
     or not exists (select 1 from public.memory_ops where room_id = v_room and op = 'accept_proposal') then
    raise exception '제안 행은 applied, 수락 기록';
  end if;
  begin
    perform public.resolve_memory_proposal(v_room, v_op, true);
    raise exception '두 번 처리 못 함';
  exception when sqlstate '22023' then null;
  end;
  raise notice 'ok 제안 수락';
end $$;

-- ── 사용자가 지운 대체 기억 → 되감아도 옛 기억이 살아나지 않음. 사라진 구간의 제안은 거둠 ──
do $$
declare
  v_room uuid := (select id from t_room);
begin
  perform public.set_memory_item_state(v_room, 'memories', 'f0000000-0000-0000-0000-0000000000f4', 'delete');
  perform public.rewind_room(v_room, 8);
  if (select status from public.memories where id = 'f0000000-0000-0000-0000-0000000000f1') <> 'superseded' then
    raise exception '사용자가 지운 기억이 대체했던 옛 기억은 그대로';
  end if;
  if (select status from public.memories where id = 'f0000000-0000-0000-0000-0000000000f3') <> 'invalidated' then
    raise exception '11번 근거의 자동 기억은 무효';
  end if;
  if (select status from public.memory_ops where room_id = v_room and op = 'invalidate' and actor = 'auto') <> 'reverted' then
    raise exception '9~12 구간 제안은 거둠';
  end if;
  raise notice 'ok 되감기: 지운 기억·제안';
end $$;

-- ── 여기서 갈라 시작(5): 원래 방은 그대로, 새 방엔 5까지의 고른 답·기억(잠긴 것 포함)·요약 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_new uuid;
  r record;
  v_old_msgs int := (select count(*) from public.messages where room_id = v_room);
begin
  -- 원래 방에서 축제 기억(f4)을 되살려, 갈라 시작 지점 뒤의 대체를 새 방이 되돌리는지 본다
  perform public.set_memory_item_state(v_room, 'memories', 'f0000000-0000-0000-0000-0000000000f4', 'restore');
  v_new := public.fork_room(v_room, 5);
  select title, next_seq, summary, summary_upto_seq, extracted_upto_seq into r from public.rooms where id = v_new;
  if r.title <> '시계탑 (분기)' or r.next_seq <> 6 or r.summary <> '' or r.summary_upto_seq <> 0
     or r.extracted_upto_seq <> 5 then
    raise exception '새 방: %', r;
  end if;
  if (select array_agg(seq order by seq) from public.messages where room_id = v_new) <> '{1,2,3,4,5}' then
    raise exception '5까지의 고른 답만';
  end if;
  if (select count(*) from public.messages where room_id = v_room) <> v_old_msgs then
    raise exception '원래 방 메시지는 그대로';
  end if;
  -- 4번 기억은 되살아남(10번 대체가 사라짐), 5번 기억(잠김)·관계(잠김), 직접 만든 도윤도 있음
  if not exists (select 1 from public.memories where room_id = v_new and content = '축제는 내일이다' and status = 'active') then
    raise exception '갈라 시작 지점 뒤의 대체는 되돌림';
  end if;
  if not exists (select 1 from public.memories where room_id = v_new and content = '리아는 목도리를 숨겼다'
                  and locked and status = 'active') then
    raise exception '고친(잠긴) 기억도 복사';
  end if;
  if not exists (select 1 from public.mem_edges e join public.mem_nodes s on s.id = e.src
                  where e.room_id = v_new and e.relation = '연인' and s.room_id = v_new) then
    raise exception '관계는 새 방 노드로';
  end if;
  if (select count(*) from public.room_participants rp join public.mem_nodes n on n.id = rp.node_id
       where rp.room_id = v_new and n.room_id = v_new) <> 1 then
    raise exception '등장 캐릭터의 노드도 새 방 것으로';
  end if;
  if exists (select 1 from public.memory_knowers k join public.memories m on m.id = k.memory_id
              join public.mem_nodes n on n.id = k.node_id
              where m.room_id = v_new and n.room_id <> v_new) then
    raise exception '아는 사람은 새 방 노드로';
  end if;
  -- 원래 방 기억은 그대로
  if (select status from public.memories where id = 'f0000000-0000-0000-0000-0000000000f4') <> 'active' then
    raise exception '원래 방 기억은 그대로';
  end if;
  raise notice 'ok 여기서 갈라 시작';
end $$;

-- ── 남의 방: 고치기·상태·제안·갈라 시작 모두 거부 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f2","role":"authenticated"}', true);
do $$
declare
  v_room uuid := (select id from t_room);
begin
  begin
    perform public.save_memory_item(v_room, 'memories', 'f0000000-0000-0000-0000-0000000000f2', '{"content":"해킹"}');
    raise exception '남의 방 기억은 못 고침';
  exception when sqlstate 'P0002' then null;
  end;
  begin
    perform public.set_memory_item_state(v_room, 'memories', 'f0000000-0000-0000-0000-0000000000f2', 'delete');
    raise exception '남의 방 기억은 못 지움';
  exception when sqlstate 'P0002' then null;
  end;
  begin
    perform public.resolve_memory_proposal(v_room, 1, true);
    raise exception '남의 방 제안은 처리 못 함';
  exception when sqlstate 'P0002' then null;
  end;
  begin
    perform public.fork_room(v_room, 3);
    raise exception '남의 방은 못 가름';
  exception when sqlstate 'P0002' then null;
  end;
  if public.room_memory_view(v_room) is not null then
    raise exception '남의 방 표는 null';
  end if;
  raise notice 'ok 권한: 남의 방';
end $$;

rollback;
