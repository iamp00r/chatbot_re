-- 다인캐 테스트 (M3 묶음 A, #86): 작품당 4명까지, 인트로 줄의 캐릭터 순서({{char2}}…), 장면 참여자, 이어 말하기 설정,
-- 합친 기본 작품. 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'multi-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'multi-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000d1', 'A'),
  ('00000000-0000-0000-0000-0000000000d2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('d0000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000d1', '리아', '{{char}}: 안녕'),
  ('d0000000-0000-0000-0000-0000000000c2', '00000000-0000-0000-0000-0000000000d1', '도윤', '{{char}}: 안녕'),
  ('d0000000-0000-0000-0000-0000000000c3', '00000000-0000-0000-0000-0000000000d1', '세라', '{{char}}: 안녕'),
  ('d0000000-0000-0000-0000-0000000000c4', '00000000-0000-0000-0000-0000000000d1', '하준', '{{char}}: 안녕'),
  ('d0000000-0000-0000-0000-0000000000c5', '00000000-0000-0000-0000-0000000000d1', '민서', '{{char}}: 안녕');
-- 순서는 id와 반대로(도윤이 첫째) — 인트로가 id가 아니라 position을 따르는지 보려고
insert into public.stories (id, owner_id, title, intro) values
  ('d0000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000d1', '셋이서',
   E'{{narrator}}: 문이 열린다.\n{{char}}: 왔어?\n{{char2}}: 어서 와요.\n{{char3}}: …안녕.\n{{char4}}: 넷째는 없음');
insert into public.story_characters (story_id, character_id, position) values
  ('d0000000-0000-0000-0000-0000000000a1', 'd0000000-0000-0000-0000-0000000000c2', 0),
  ('d0000000-0000-0000-0000-0000000000a1', 'd0000000-0000-0000-0000-0000000000c1', 1),
  ('d0000000-0000-0000-0000-0000000000a1', 'd0000000-0000-0000-0000-0000000000c3', 2);

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);

-- ── 작품당 4명까지 ──
do $$
begin
  insert into public.story_characters (story_id, character_id, position) values
    ('d0000000-0000-0000-0000-0000000000a1', 'd0000000-0000-0000-0000-0000000000c4', 3);
  begin
    insert into public.story_characters (story_id, character_id, position) values
      ('d0000000-0000-0000-0000-0000000000a1', 'd0000000-0000-0000-0000-0000000000c5', 4);
    raise exception '5명째를 넣을 수 있으면 안 됨';
  exception when check_violation then null;
  end;
  delete from public.story_characters
   where story_id = 'd0000000-0000-0000-0000-0000000000a1' and character_id = 'd0000000-0000-0000-0000-0000000000c4';
  raise notice 'ok  작품당 등장 캐릭터는 4명까지';
end $$;

-- ── 인트로: {{char}}·{{char2}}·{{char3}}가 position 순 캐릭터, 없는 순서({{char4}})는 첫 캐릭터 ──
do $$
declare
  v_room uuid := public.start_room('d0000000-0000-0000-0000-0000000000a1');
  v_ids uuid[];
begin
  select array_agg(character_id order by seq) into v_ids
    from public.messages where room_id = v_room and role = 'character';
  if v_ids <> array['d0000000-0000-0000-0000-0000000000c2', 'd0000000-0000-0000-0000-0000000000c1',
                    'd0000000-0000-0000-0000-0000000000c3', 'd0000000-0000-0000-0000-0000000000c2']::uuid[] then
    raise exception '인트로 화자 순서가 틀림: %', v_ids;
  end if;
  if exists (select 1 from public.messages where room_id = v_room
              and present_character_ids <> array['d0000000-0000-0000-0000-0000000000c1',
                    'd0000000-0000-0000-0000-0000000000c2', 'd0000000-0000-0000-0000-0000000000c3']::uuid[]) then
    raise exception '인트로 메시지의 장면 참여자는 세 명 모두(id 순)';
  end if;
  if (select count(*) from public.room_participants where room_id = v_room and in_scene) <> 3 then
    raise exception '참여자 3명이 모두 장면에 있어야 함';
  end if;
  if (select auto_continue from public.rooms where id = v_room) <> 0 then
    raise exception '이어 말하기 기본값은 0';
  end if;
  perform set_config('test.room', v_room::text, true);
  raise notice 'ok  인트로 줄마다 그 순서의 캐릭터가 말한다';
end $$;

-- ── 장면 참여자: 빼면 다음 내 메시지의 present_character_ids에서 빠진다, 마지막 한 명은 못 뺀다 ──
do $$
declare
  v_room uuid := current_setting('test.room')::uuid;
  v_present uuid[];
  v jsonb;
begin
  v_present := public.set_in_scene(v_room, 'd0000000-0000-0000-0000-0000000000c1', false);
  if v_present <> array['d0000000-0000-0000-0000-0000000000c2', 'd0000000-0000-0000-0000-0000000000c3']::uuid[] then
    raise exception '뺀 뒤 장면: %', v_present;
  end if;
  v := public.begin_turn(v_room, '리아 없나?');
  if (select present_character_ids from public.messages where id = (v->>'userMessageId')::uuid)
     <> v_present then
    raise exception '내 메시지의 장면 참여자에 뺀 캐릭터가 없어야 함';
  end if;
  perform public.set_in_scene(v_room, 'd0000000-0000-0000-0000-0000000000c2', false);
  begin
    perform public.set_in_scene(v_room, 'd0000000-0000-0000-0000-0000000000c3', false);
    raise exception '마지막 한 명을 뺄 수 있으면 안 됨';
  exception when check_violation then null;
  end;
  if not (select in_scene from public.room_participants
           where room_id = v_room and character_id = 'd0000000-0000-0000-0000-0000000000c3') then
    raise exception '거절된 변경은 되돌려져야 함';
  end if;
  v_present := public.set_in_scene(v_room, 'd0000000-0000-0000-0000-0000000000c1', true);
  if cardinality(v_present) <> 2 then raise exception '다시 넣기: %', v_present; end if;
  begin
    perform public.set_in_scene(v_room, 'd0000000-0000-0000-0000-0000000000c5', true);
    raise exception '방에 없는 캐릭터는 안 됨';
  exception when no_data_found then null;
  end;
  raise notice 'ok  장면 참여자 넣고 빼기, 마지막 한 명은 못 뺀다';
end $$;

-- ── 이어 말하기 설정 0~3 ──
do $$
declare v_room uuid := current_setting('test.room')::uuid;
begin
  update public.rooms set auto_continue = 3 where id = v_room;
  begin
    update public.rooms set auto_continue = 4 where id = v_room;
    raise exception '4는 안 됨';
  exception when check_violation then null;
  end;
  raise notice 'ok  이어 말하기는 0~3';
end $$;

-- ── 남의 방 장면은 못 바꾼다 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d2","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.set_in_scene(current_setting('test.room')::uuid, 'd0000000-0000-0000-0000-0000000000c1', false);
    raise exception '남의 방을 바꿀 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  raise notice 'ok  남의 방의 장면 참여자는 바꿀 수 없다';
end $$;

-- ── 합친 기본 작품: 서윤(첫째)·도현(둘째)이 인트로에서 말한다 ──
do $$
declare
  v_room uuid := public.start_room('0f1c1a10-0000-4000-8000-000000000103');
  v_ids uuid[];
begin
  select array_agg(character_id order by seq) into v_ids
    from public.messages where room_id = v_room and role = 'character';
  if v_ids <> array['0f1c1a10-0000-4000-8000-000000000002', '0f1c1a10-0000-4000-8000-000000000001',
                    '0f1c1a10-0000-4000-8000-000000000002']::uuid[] then
    raise exception '합친 기본 작품 인트로 화자: %', v_ids;
  end if;
  if (select count(*) from public.room_participants where room_id = v_room) <> 2 then
    raise exception '두 캐릭터가 참여자';
  end if;
  raise notice 'ok  합친 기본 작품으로 대화를 시작하면 두 캐릭터가 함께 나온다';
end $$;

rollback;
