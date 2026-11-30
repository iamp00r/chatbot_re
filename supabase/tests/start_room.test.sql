-- 대화 시작 테스트 (M1-4): start_room — 방·등장 캐릭터·인트로 메시지, 기본 페르소나, 권한
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'room-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000e2', 'room-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000e1', 'A'),
  ('00000000-0000-0000-0000-0000000000e2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000e1', '리아', '{{char}}: 안녕');
-- A의 작품: 인트로 4줄(내레이션 두 줄짜리, 나, 캐릭터, 빈 줄은 무시)
insert into public.stories (id, owner_id, title, intro, visibility) values
  ('b0000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000e1', '비 오는 찻집',
   E'{{narrator}}: 문이 열린다.\n빗소리가 들어온다.\n{{user}}: 실례합니다.\n{{char}}: 어서 오세요.\n{{narrator}}:   ',
   'unlisted');
insert into public.story_characters (story_id, character_id, talkativeness) values
  ('b0000000-0000-0000-0000-000000000001', 'a0000000-0000-0000-0000-0000000000a1', 0.7);
insert into public.personas (id, owner_id, name) values
  ('c0000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000e1', 'A의 나'),
  ('c0000000-0000-0000-0000-0000000000a2', '00000000-0000-0000-0000-0000000000e1', 'A의 다른 나'),
  ('c0000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000e2', 'B의 나');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);

-- ── 페르소나를 비우면 기본 페르소나, 인트로가 첫 메시지들 ──
do $$
declare
  v_room uuid := public.start_room('b0000000-0000-0000-0000-000000000001');
  v_msgs text;
begin
  if (select persona_id from public.rooms where id = v_room) is distinct from 'c0000000-0000-0000-0000-0000000000a1' then
    raise exception '기본 페르소나가 들어가야 함';
  end if;
  if (select title from public.rooms where id = v_room) <> '비 오는 찻집' then
    raise exception '방 제목은 작품 제목';
  end if;
  if (select next_seq from public.rooms where id = v_room) <> 4 then
    raise exception 'next_seq는 인트로 메시지 수 + 1이어야 함';
  end if;
  if (select count(*) from public.room_participants
      where room_id = v_room and character_id = 'a0000000-0000-0000-0000-0000000000a1' and talkativeness = 0.7::real) <> 1 then
    raise exception '등장 캐릭터가 참여자로 들어가야 함';
  end if;
  select string_agg(seq || '|' || role || '|' || coalesce(character_id::text, '-') || '|' || content, ' / ' order by seq)
    into v_msgs from public.messages where room_id = v_room;
  if v_msgs <> E'1|narrator|-|문이 열린다.\n빗소리가 들어온다. / 2|user|-|실례합니다. / 3|character|a0000000-0000-0000-0000-0000000000a1|어서 오세요.' then
    raise exception '인트로 메시지가 다름: %', v_msgs;
  end if;
  if exists (select 1 from public.messages where room_id = v_room
             and (not is_selected or variant <> 0 or present_character_ids <> '{a0000000-0000-0000-0000-0000000000a1}')) then
    raise exception '인트로 메시지는 선택된 변형 0, 장면 참여자는 등장 캐릭터';
  end if;
  raise notice 'ok  대화 시작: 기본 페르소나, 등장 캐릭터, 인트로가 줄마다 첫 메시지(seq 1~3)';
end $$;

-- 직접 고른 페르소나
do $$
declare v_room uuid := public.start_room('b0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-0000000000a2');
begin
  if (select persona_id from public.rooms where id = v_room) is distinct from 'c0000000-0000-0000-0000-0000000000a2' then
    raise exception '고른 페르소나가 들어가야 함';
  end if;
  raise notice 'ok  고른 페르소나로 시작한다';
end $$;

-- 남의 페르소나는 거부, 실패하면 방도 남지 않는다
do $$
declare v_before int := (select count(*) from public.rooms);
begin
  begin
    perform public.start_room('b0000000-0000-0000-0000-000000000001', 'c0000000-0000-0000-0000-0000000000b1');
    raise exception '남의 페르소나로 시작할 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  if (select count(*) from public.rooms) <> v_before then
    raise exception '실패한 시작이 방을 남기면 안 됨';
  end if;
  raise notice 'ok  남의 페르소나는 거부하고, 방도 남지 않는다';
end $$;

-- ── B: 남의 링크 공유 작품으로는 시작할 수 없다(M1-4 결정), 페르소나가 없으면 null ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.start_room('b0000000-0000-0000-0000-000000000001');
    raise exception 'B가 A의 링크 공유 작품으로 방을 만들 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  if (select count(*) from public.messages) <> 0 or (select count(*) from public.rooms) <> 0 then
    raise exception 'B에게 A의 방·메시지가 보이면 안 됨';
  end if;
  raise notice 'ok  남의 링크 공유 작품으로는 시작할 수 없다';
end $$;

-- ── 로그인하지 않으면 함수를 부를 수 없다 ──
reset role;
set local role anon;
do $$
begin
  begin
    perform public.start_room('b0000000-0000-0000-0000-000000000001');
    raise exception 'anon이 start_room을 부를 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  로그인하지 않으면 부를 수 없다';
end $$;

rollback;
