-- 기억을 넓힌다 테스트 (M2 묶음 C2): 미해결 일(thread)·검색 단서(cues)·상태창(reply_state)
-- 원작 → 새 방 복사, 검색 재료의 단서, 표에서 미해결 일 저장, 갈라 시작 복사, 제약
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000c1', 'memory-c2-a@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000c1', '에이');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c1', '시계탑',
   E'{{narrator}}: 축제 전날.\n{{char}}: 왔구나.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000c1', 'a0000000-0000-0000-0000-0000000000c1');
-- 원작 기억: 미해결 일 + 단서
insert into public.canon_memories (story_id, content, kind, importance, cues) values
  ('b0000000-0000-0000-0000-0000000000c1', '할아버지의 일기장은 아직 찾지 못했다', 'thread', 4,
   '{일기장,창고}');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
create temp table t_room as
  select public.start_room('b0000000-0000-0000-0000-0000000000c1', null) as id;
reset role;
grant all on t_room to authenticated;

do $$
declare
  v_room uuid := (select id from t_room);
  v_mem public.memories%rowtype;
begin
  select * into v_mem from public.memories where room_id = v_room;
  if v_mem.kind <> 'thread' or v_mem.cues <> '{일기장,창고}' or v_mem.origin <> 'canon' then
    raise exception 'FAIL 원작 미해결 일·단서 복사: % % %', v_mem.kind, v_mem.cues, v_mem.origin;
  end if;
  raise notice 'ok  원작의 미해결 일·검색 단서가 새 방에 복사된다';

  -- 파이프라인이 쓰는 것처럼: 단서 단 자동 기억, 상태창 달린 답
  insert into public.memories (room_id, content, kind, importance, knowledge, origin, source_seqs, cues)
    values (v_room, '리아는 작년에 선배에게 고백했다가 거절당했다', 'event', 4, 'everyone', 'auto', '{3}',
            '{고백,거절}');
  insert into public.messages (room_id, seq, role, content) values (v_room, 3, 'user', '안녕');
  insert into public.messages (room_id, seq, role, character_id, content, reply_state)
    values (v_room, 4, 'character', 'a0000000-0000-0000-0000-0000000000c1', '어서 와.',
            '{"time":"밤","place":"서점","mood":"졸림","thought":"집에 가고 싶다"}');
end $$;

-- 검색 재료에 단서가 실린다(화자 관점, 사용자 권한)
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
do $$
declare
  v_room uuid := (select id from t_room);
  v_src jsonb;
  v_id uuid;
  v_new uuid;
begin
  v_src := public.room_memory_for_prompt(v_room, 'a0000000-0000-0000-0000-0000000000c1');
  if not exists (select 1 from jsonb_array_elements(v_src -> 'memories') m
                  where m -> 'cues' = '["고백","거절"]'::jsonb) then
    raise exception 'FAIL 검색 재료 cues: %', v_src -> 'memories';
  end if;
  raise notice 'ok  검색 재료(room_memory_for_prompt)에 단서가 있다';

  -- 표에서 미해결 일로 저장할 수 있다(단서는 사용자가 고치는 칸이 아니라 그대로)
  v_id := public.save_memory_item(v_room, 'memories', null, jsonb_build_object(
    'content', '하준은 리아에게 빌린 우산을 아직 돌려주지 않았다', 'kind', 'thread', 'importance', 3,
    'knowledge', 'everyone',
    'subjects', jsonb_build_array((select id from public.mem_nodes where room_id = v_room and kind = 'user')),
    'cues', jsonb_build_array('무시됨')));
  if (select kind from public.memories where id = v_id) <> 'thread'
     or (select cues from public.memories where id = v_id) <> '{}' then
    raise exception 'FAIL 표에서 미해결 일 저장';
  end if;
  raise notice 'ok  표에서 미해결 일을 저장한다(단서 칸은 받지 않는다)';

  -- 갈라 시작: 상태창과 단서도 복사
  v_new := public.fork_room(v_room, 4);
  if (select reply_state ->> 'mood' from public.messages where room_id = v_new and seq = 4) <> '졸림' then
    raise exception 'FAIL 갈라 시작 reply_state';
  end if;
  if not exists (select 1 from public.memories where room_id = v_new and cues = '{고백,거절}') then
    raise exception 'FAIL 갈라 시작 cues';
  end if;
  raise notice 'ok  여기서 갈라 시작하면 상태창·단서도 복사된다';
end $$;
reset role;

-- 제약: 상태창은 객체만, 단서는 6개까지, 종류는 정한 것만
do $$
declare
  v_room uuid := (select id from t_room);
begin
  begin
    update public.messages set reply_state = '"밤"' where room_id = v_room and seq = 4;
    raise exception 'FAIL reply_state 객체가 아니어도 들어감';
  exception when check_violation then null;
  end;
  begin
    update public.memories set cues = '{a,b,c,d,e,f,g}' where room_id = v_room;
    raise exception 'FAIL 단서 7개가 들어감';
  exception when check_violation then null;
  end;
  begin
    update public.memories set kind = 'belief' where room_id = v_room;
    raise exception 'FAIL 없는 종류가 들어감';
  exception when check_violation then null;
  end;
  raise notice 'ok  상태창은 객체만, 단서는 6개까지, 기억 종류는 정한 것만';
end $$;

rollback;
