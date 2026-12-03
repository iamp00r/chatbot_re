-- 기억 파이프라인 테스트 (M2 묶음 A): 기본 노드·원작 복사(M2-1), 작업 큐 제약(M2-2),
-- 되감기·다시 생성 시 무효화·되살리기(M2-8), 기억 보기(간단), 권한
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'memory-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'memory-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000d1', '에이'),
  ('00000000-0000-0000-0000-0000000000d2', '비');
insert into public.personas (id, owner_id, name) values
  ('c0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '하준');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '시계탑',
   E'{{narrator}}: 축제 전날.\n{{char}}: 왔구나.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000d1', 'a0000000-0000-0000-0000-0000000000d1');
-- 원작 기억(시드): 리아(캐릭터)·나(사용자)·시계탑(장소), 관계 2개, 기억 2개
insert into public.canon_nodes (id, story_id, kind, name, aliases, summary, character_id, is_user) values
  ('e0000000-0000-0000-0000-0000000000d1', 'b0000000-0000-0000-0000-0000000000d1', 'character', '리아',
   '{리아쨩}', '꽃집 딸', 'a0000000-0000-0000-0000-0000000000d1', false),
  ('e0000000-0000-0000-0000-0000000000d2', 'b0000000-0000-0000-0000-0000000000d1', 'user', '{{user}}',
   '{}', '리아의 소꿉친구', null, true),
  ('e0000000-0000-0000-0000-0000000000d3', 'b0000000-0000-0000-0000-0000000000d1', 'place', '시계탑',
   '{}', '마을 중앙', null, false);
insert into public.canon_edges (story_id, src, dst, relation, description, affinity) values
  ('b0000000-0000-0000-0000-0000000000d1', 'e0000000-0000-0000-0000-0000000000d1',
   'e0000000-0000-0000-0000-0000000000d2', '소꿉친구', '어릴 적 {{user}}의 약속을 기억함', 60),
  ('b0000000-0000-0000-0000-0000000000d1', 'e0000000-0000-0000-0000-0000000000d2',
   'e0000000-0000-0000-0000-0000000000d1', '소꿉친구', '', 50);
insert into public.canon_memories (story_id, content, kind, importance, subject_node_ids, knower_node_ids) values
  ('b0000000-0000-0000-0000-0000000000d1', '시계탑은 밤 10시 이후 출입 금지다', 'fact', 3,
   '{e0000000-0000-0000-0000-0000000000d3}', null),
  ('b0000000-0000-0000-0000-0000000000d1', '리아는 {{user}}에게 반했다', 'secret', 5,
   '{e0000000-0000-0000-0000-0000000000d1}', '{e0000000-0000-0000-0000-0000000000d1,e0000000-0000-0000-0000-0000000000d3}');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);

create temp table t_room as
  select public.start_room('b0000000-0000-0000-0000-0000000000d1', 'c0000000-0000-0000-0000-0000000000d1') as id;

-- ── M2-1: 등장 캐릭터·나 노드, 원작 노드·관계·기억 복사 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_ria uuid;
  v_me uuid;
begin
  select id into v_ria from public.mem_nodes
   where room_id = v_room and kind = 'character' and character_id = 'a0000000-0000-0000-0000-0000000000d1';
  select id into v_me from public.mem_nodes where room_id = v_room and kind = 'user';
  if v_ria is null or v_me is null then
    raise exception '캐릭터 노드와 나 노드가 있어야 함';
  end if;
  if (select name from public.mem_nodes where id = v_me) <> '하준' then
    raise exception '나 노드 이름은 페르소나 이름(하준)이어야 함';
  end if;
  if (select node_id from public.room_participants where room_id = v_room) <> v_ria then
    raise exception 'room_participants.node_id가 캐릭터 노드를 가리켜야 함';
  end if;
  if (select summary from public.mem_nodes where id = v_ria) <> '꽃집 딸'
     or (select aliases from public.mem_nodes where id = v_ria) <> '{리아쨩}' then
    raise exception '원작의 캐릭터 노드 요약·별칭을 가져와야 함';
  end if;
  if (select count(*) from public.mem_nodes where room_id = v_room) <> 3
     or not exists (select 1 from public.mem_nodes where room_id = v_room and name = '시계탑' and kind = 'place') then
    raise exception '노드는 리아·하준·시계탑 3개여야 함';
  end if;
  if (select count(*) from public.mem_nodes where room_id = v_room and origin <> 'canon') > 0 then
    raise exception '기본·원작 노드는 origin=canon';
  end if;
  if (select affinity from public.mem_edges where room_id = v_room and src = v_ria and dst = v_me) <> 60 then
    raise exception '리아 → 나 호감도 60이 복사돼야 함';
  end if;
  if (select affinity from public.mem_edges where room_id = v_room and src = v_me and dst = v_ria) is not null then
    raise exception '나 → 캐릭터는 호감도 숫자 없이(null)';
  end if;
  if (select knowledge from public.memories where room_id = v_room and kind = 'fact') <> 'everyone' then
    raise exception '아는 사람이 null인 원작 기억은 everyone';
  end if;
  -- 비밀: 아는 사람은 리아만(시계탑은 장소라 빠진다)
  if (select array_agg(node_id) from public.memory_knowers k
        join public.memories m on m.id = k.memory_id
       where m.room_id = v_room and m.kind = 'secret') <> array[v_ria] then
    raise exception '비밀의 아는 사람은 리아 노드 하나여야 함(장소 노드 제외)';
  end if;
  -- 원작 글의 {{user}}는 페르소나 이름으로(20261203000004)
  if (select content from public.memories where room_id = v_room and kind = 'secret') <> '리아는 하준에게 반했다'
     or (select description from public.mem_edges where room_id = v_room and src = v_ria and dst = v_me)
        <> '어릴 적 하준의 약속을 기억함' then
    raise exception '원작 글의 {{user}}는 방의 페르소나 이름으로 바뀌어야 함';
  end if;
  -- 다시 불러도 그대로
  if private.ensure_room_nodes(v_room) <> 0
     or (select count(*) from public.mem_nodes where room_id = v_room) <> 3 then
    raise exception 'ensure_room_nodes는 다시 불러도 노드를 더 만들지 않아야 함';
  end if;
  raise notice 'ok  M2-1 기본 노드(캐릭터·나)와 원작 노드·관계·기억 복사, 나 → 캐릭터 호감도 없음, {{user}} → 페르소나 이름';
end $$;

-- 메시지 3~14 (나·캐릭터 번갈아)
do $$
declare
  v_room uuid := (select id from t_room);
begin
  for i in 3..14 loop
    insert into public.messages (room_id, seq, role, character_id, content)
    values (v_room, i, case when i % 2 = 1 then 'user' else 'character' end,
            case when i % 2 = 0 then 'a0000000-0000-0000-0000-0000000000d1'::uuid end, '메시지 ' || i);
  end loop;
  update public.rooms set next_seq = 15, extracted_upto_seq = 14 where id = v_room;
end $$;

-- 자동 기억(추출 결과 흉내). 쓰기는 서버(관리자)가 하므로 역할을 잠시 풀고 넣는다
reset role;
do $$
declare
  v_room uuid := (select id from t_room);
  v_ria uuid := (select id from public.mem_nodes where room_id = (select id from t_room) and kind = 'character');
  v_me uuid := (select id from public.mem_nodes where room_id = (select id from t_room) and kind = 'user');
  v_old_mem uuid;
  v_new_mem uuid;
  v_old_edge uuid;
  v_new_edge uuid;
  v_npc uuid;
begin
  -- 5번에서 생긴 기억을 13번에서 대체
  insert into public.memories (room_id, content, origin, source_seqs, status)
    values (v_room, '리아는 하준과 시계탑에서 만나기로 했다', 'auto', '{5}', 'superseded') returning id into v_old_mem;
  insert into public.memories (room_id, content, origin, source_seqs)
    values (v_room, '리아는 하준과 약속 장소를 분수대로 바꿨다', 'auto', '{13}') returning id into v_new_mem;
  update public.memories set superseded_by = v_new_mem where id = v_old_mem;
  insert into public.memories (room_id, content, origin, source_seqs) values
    (v_room, '13에서만 생긴 기억', 'auto', '{13}'),
    (v_room, '10·13 근거 기억', 'auto', '{10,13}'),
    (v_room, '잠긴 13 기억', 'auto', '{13}');
  update public.memories set locked = true where content = '잠긴 13 기억';
  -- 관계: 5번(호감 60) → 13번(호감 80)
  select id into v_old_edge from public.mem_edges where room_id = v_room and src = v_ria and dst = v_me;
  insert into public.mem_edges (room_id, src, dst, relation, affinity, origin, source_seqs, valid_from_seq)
    values (v_room, v_ria, v_me, '연인', 80, 'auto', '{13}', 13) returning id into v_new_edge;
  update public.mem_edges set status = 'superseded', superseded_by = v_new_edge, valid_to_seq = 13
   where id = v_old_edge;
  -- 13번에서 처음 나온 인물
  insert into public.mem_nodes (room_id, kind, name, origin, source_seqs)
    values (v_room, 'npc', '도윤', 'auto', '{13}') returning id into v_npc;
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);

-- ── M2-8: 12로 되감으면 13에서 생긴 자동 기억이 invalidated, 잠긴 것은 유지, 대체됐던 것은 되살아남 ──
reset role;
insert into public.memory_jobs (room_id, kind, from_seq, to_seq, status)
  values ((select id from t_room), 'extract', 13, 14, 'running');
set local role authenticated;

do $$
declare
  v_room uuid := (select id from t_room);
begin
  perform public.rewind_room(v_room, 12);
  if (select status from public.memories where room_id = v_room and content = '13에서만 생긴 기억') <> 'invalidated' then
    raise exception '13번에서 생긴 자동 기억은 invalidated여야 함';
  end if;
  if (select status from public.memories where room_id = v_room and content = '잠긴 13 기억') <> 'active' then
    raise exception '잠긴 항목은 유지돼야 함';
  end if;
  if (select source_seqs from public.memories where room_id = v_room and content = '10·13 근거 기억') <> '{10}'
     or (select status from public.memories where room_id = v_room and content = '10·13 근거 기억') <> 'active' then
    raise exception '근거 일부만 지워진 기억은 남고 근거에서 13만 빠져야 함';
  end if;
  if (select status from public.memories where room_id = v_room and content like '%분수대%') <> 'invalidated'
     or (select status from public.memories where room_id = v_room and content like '%시계탑에서 만나기로%') <> 'active'
     or (select superseded_by from public.memories where room_id = v_room and content like '%시계탑에서 만나기로%') is not null then
    raise exception '대체한 기억이 무효화되면 옛 기억이 다시 active여야 함';
  end if;
  if (select count(*) from public.mem_edges where room_id = v_room and relation = '연인' and status = 'invalidated') <> 1
     or (select valid_to_seq from public.mem_edges where room_id = v_room and relation = '소꿉친구' and affinity = 60) is not null
     or (select status from public.mem_edges where room_id = v_room and relation = '소꿉친구' and affinity = 60) <> 'active' then
    raise exception '관계도 옛 관계(소꿉친구 60)로 되돌아가야 함(valid_to_seq = null)';
  end if;
  if (select status from public.mem_nodes where room_id = v_room and name = '도윤') <> 'invalidated' then
    raise exception '13번에서 처음 나온 자동 노드는 invalidated';
  end if;
  if (select status from public.mem_nodes where room_id = v_room and kind = 'user') <> 'active' then
    raise exception '기본 노드(canon)는 유지';
  end if;
  if (select extracted_upto_seq from public.rooms where id = v_room) <> 12 then
    raise exception '추출 위치는 12로';
  end if;
  if (select status from public.memory_jobs where room_id = v_room) <> 'canceled' then
    raise exception '진행 중인 추출 작업은 canceled';
  end if;
  if (select count(*) from public.memory_ops where room_id = v_room and op = 'invalidate') <> 4
     or (select count(*) from public.memory_ops where room_id = v_room and op = 'restore') <> 2 then
    raise exception 'memory_ops에 무효화 4건(기억 2·관계 1·노드 1)·되살림 2건이 남아야 함: %',
      (select string_agg(op || ':' || target_table, ',') from public.memory_ops where room_id = v_room);
  end if;
  raise notice 'ok  M2-8 되감기: 13번 자동 기억 invalidated, 잠긴 항목 유지, 대체됐던 기억·관계 되살림, 작업 취소';
end $$;

-- ── M2-8: 이미 추출한 답을 다시 생성하면 그 답(12) 근거의 자동 기억만 무효화 ──
reset role;
insert into public.memories (room_id, content, origin, source_seqs)
  values ((select id from t_room), '12번 답에서 생긴 기억', 'auto', '{12}'),
         ((select id from t_room), '11번에서 생긴 기억', 'auto', '{11}');
update public.rooms set extracted_upto_seq = 12 where id = (select id from t_room);
set local role authenticated;
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
begin
  v := public.begin_regenerate(v_room);
  if (v->>'seq')::bigint <> 12 then
    raise exception '12번 답을 다시 생성해야 함: %', v;
  end if;
  if (select status from public.memories where room_id = v_room and content = '12번 답에서 생긴 기억') <> 'invalidated'
     or (select status from public.memories where room_id = v_room and content = '11번에서 생긴 기억') <> 'active' then
    raise exception '다시 생성하는 답(12) 근거의 기억만 무효화해야 함';
  end if;
  if (select extracted_upto_seq from public.rooms where id = v_room) <> 11 then
    raise exception '추출 위치는 11로';
  end if;
  raise notice 'ok  M2-8 다시 생성: 그 답 근거의 자동 기억만 무효화, 추출 위치를 답 앞으로';
end $$;

-- ── 기억 보기(간단) ──
do $$
declare
  v jsonb := public.room_memory_view((select id from t_room));
begin
  -- 묶음 C1부터 지운(무효)·대체된 항목도 오고 status로 구분한다(활성 먼저)
  if (select count(*) from jsonb_array_elements(v->'nodes') x where x->>'status' = 'active') <> 3
     or v->'nodes'->0->>'kind' <> 'character' then
    raise exception '활성 노드 3개(캐릭터 먼저): %', v->'nodes';
  end if;
  if (select count(*) from jsonb_array_elements(v->'edges') x where x->>'status' = 'active') <> 2 then
    raise exception '활성 관계 2개: %', v->'edges';
  end if;
  if (v->>'extractedUptoSeq')::bigint <> 11 or v->'lastJob'->>'status' <> 'canceled' then
    raise exception '추출 위치·최근 작업: %', v;
  end if;
  if v->'memories'->0->>'status' <> 'active' then
    raise exception '활성 기억이 먼저';
  end if;
  raise notice 'ok  기억 보기: 노드·관계·기억(활성 먼저)·추출 위치·최근 작업';
end $$;

-- ── 작업 큐: 방마다 같은 종류의 진행 중 작업은 하나 ──
reset role;
do $$
declare
  v_room uuid := (select id from t_room);
begin
  insert into public.memory_jobs (room_id, kind, from_seq, to_seq) values (v_room, 'extract', 12, 14);
  begin
    insert into public.memory_jobs (room_id, kind, from_seq, to_seq) values (v_room, 'extract', 12, 16);
    raise exception '진행 중인 extract가 있으면 하나 더 넣을 수 없어야 함';
  exception when unique_violation then null;
  end;
  raise notice 'ok  M2-2 방마다 진행 중인 추출 작업은 하나';
end $$;

-- ── 남의 방 ──
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d2","role":"authenticated"}', true);
do $$
declare
  v_room uuid := (select id from t_room);
begin
  begin
    perform private.invalidate_memory_after(v_room, 0, 'attack');
    raise exception 'B가 A 방의 기억을 무효화할 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  begin
    perform private.ensure_room_nodes(v_room);
    raise exception 'B가 A 방의 노드를 만들 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  if public.room_memory_view(v_room) is not null then
    raise exception 'B는 A 방의 기억을 볼 수 없어야 함';
  end if;
  if exists (select 1 from public.memory_jobs where room_id = v_room) then
    raise exception 'B는 A 방의 작업을 볼 수 없어야 함';
  end if;
  raise notice 'ok  남의 방의 기억은 보거나 무효화할 수 없다';
end $$;

-- ── 로그인하지 않으면 부를 수 없다 ──
reset role;
set local role anon;
do $$
begin
  begin
    perform public.room_memory_view((select id from t_room));
    raise exception 'anon이 room_memory_view를 부를 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  로그인하지 않으면 부를 수 없다';
end $$;

rollback;
