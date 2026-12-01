-- 채팅방 목록·이름·삭제 테스트 (M1-11): last_message_at 트리거, list_my_rooms, 이름 길이,
-- 방을 지워도 generation_logs가 남는지(사용량 한도), 지운 방의 프롬프트 비우기, 권한
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000c1', 'roomlist-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'roomlist-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000c1', 'A'),
  ('00000000-0000-0000-0000-0000000000c2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000c1', '00000000-0000-0000-0000-0000000000c1', '찻집',
   E'{{narrator}}: 문이 열린다.\n{{char}}: 어서 오세요.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000c1', 'a0000000-0000-0000-0000-0000000000c1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);

create temp table t_rooms as
  select public.start_room('b0000000-0000-0000-0000-0000000000c1') as id, 1 as n
  union all
  select public.start_room('b0000000-0000-0000-0000-0000000000c1'), 2;

-- ── 메시지가 생기면 last_message_at이 오르고, 이름만 바꾸면 그대로다 ──
do $$
declare
  v_room uuid := (select id from t_rooms where n = 1);
  v jsonb;
begin
  update public.rooms set last_message_at = now() - interval '1 day' where id = v_room;
  update public.rooms set title = '새 이름' where id = v_room;
  if (select last_message_at from public.rooms where id = v_room) >= now() - interval '1 hour' then
    raise exception '이름만 바꾸면 last_message_at은 그대로여야 함';
  end if;
  v := public.begin_turn(v_room, '안녕하세요');
  if (select last_message_at from public.rooms where id = v_room) <> now() then
    raise exception '메시지를 보내면 last_message_at = now()여야 함';
  end if;
  raise notice 'ok  last_message_at: 메시지가 생기면 갱신, 이름 변경으로는 안 바뀜';
end $$;

-- ── list_my_rooms: 최근 대화 순, 이름·작품·캐릭터·마지막 메시지 ──
do $$
declare
  v_first uuid := (select id from t_rooms where n = 1);
  v_second uuid := (select id from t_rooms where n = 2);
  r record;
begin
  update public.rooms set last_message_at = now() - interval '2 day' where id = v_first;
  update public.rooms set last_message_at = now() - interval '1 day' where id = v_second;
  if (select array_agg(l.id) from public.list_my_rooms() l) <> array[v_second, v_first] then
    raise exception '최근 대화 순이어야 함';
  end if;
  select * into r from public.list_my_rooms() l where l.id = v_first;
  if r.title <> '새 이름' or r.story_title <> '찻집' or r.character_name <> '리아'
     or r.last_role <> 'user' or r.last_content <> '안녕하세요' then
    raise exception '목록 칸이 틀림: %', row_to_json(r);
  end if;
  select * into r from public.list_my_rooms() l where l.id = v_second;
  if r.last_role <> 'character' or r.last_content <> '어서 오세요.' then
    raise exception '인트로만 있는 방의 마지막 메시지가 틀림: %', row_to_json(r);
  end if;
  if (select count(*) from public.list_my_rooms(1)) <> 1 then
    raise exception 'p_limit이 적용돼야 함';
  end if;
  raise notice 'ok  list_my_rooms: 최근 대화 순, 이름·작품·캐릭터·마지막 메시지';
end $$;

-- ── 이름 길이: 51자는 거부, null(작품 제목으로)은 허용 ──
do $$
declare
  v_room uuid := (select id from t_rooms where n = 1);
begin
  begin
    update public.rooms set title = repeat('가', 51) where id = v_room;
    raise exception '51자 이름은 거부돼야 함';
  exception when check_violation then null;
  end;
  begin
    update public.rooms set title = '' where id = v_room;
    raise exception '빈 이름은 거부돼야 함';
  exception when check_violation then null;
  end;
  update public.rooms set title = null where id = v_room;
  update public.rooms set title = repeat('가', 50) where id = v_room;
  raise notice 'ok  rooms_title_len: 1~50자 또는 null';
end $$;

-- ── 남의 방: 목록에 안 보이고, 이름을 바꾸거나 지울 수 없다 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
do $$
declare
  v_room uuid := (select id from t_rooms where n = 1);
  v_count int;
begin
  if (select count(*) from public.list_my_rooms()) <> 0 then
    raise exception 'B의 목록에 A의 방이 보이면 안 됨';
  end if;
  update public.rooms set title = '훔친 이름' where id = v_room;
  get diagnostics v_count = row_count;
  if v_count <> 0 then raise exception 'B가 A의 방 이름을 바꾸면 안 됨'; end if;
  delete from public.rooms where id = v_room;
  get diagnostics v_count = row_count;
  if v_count <> 0 then raise exception 'B가 A의 방을 지우면 안 됨'; end if;
  raise notice 'ok  남의 방: 목록·이름 변경·삭제 모두 막힘';
end $$;

-- ── 방을 지워도 사용량 로그는 남고, 프롬프트 본문만 비워진다 ──
reset role;
insert into public.generation_logs (owner_id, room_id, message_id, purpose, model, prompt, input_tokens, output_tokens)
  select '00000000-0000-0000-0000-0000000000c1', r.id,
         (select m.id from public.messages m where m.room_id = r.id order by m.seq desc limit 1),
         'chat', 'fake:test', '{"messages":["비밀 대화"]}'::jsonb, 100, 20
    from t_rooms r where r.n = 1;
-- owner_id가 없는 옛 로그(마이그레이션 전 행)도 지울 때 방 주인으로 채워진다
insert into public.generation_logs (room_id, purpose, model, prompt, input_tokens, output_tokens)
  select r.id, 'chat', 'fake:test', '{"messages":["옛 대화"]}'::jsonb, 7, 3
    from t_rooms r where r.n = 1;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
do $$
declare
  v_room uuid := (select id from t_rooms where n = 1);
  v_count int;
begin
  delete from public.rooms where id = v_room;
  get diagnostics v_count = row_count;
  if v_count <> 1 then raise exception 'A는 자기 방을 지울 수 있어야 함'; end if;
  if exists (select 1 from public.messages where room_id = v_room) then
    raise exception '방의 메시지는 함께 지워져야 함';
  end if;
  -- A의 JWT로 읽는다(RLS: owner_id가 나인 로그)
  if (select count(*) from public.generation_logs where purpose = 'chat' and model = 'fake:test') <> 2 then
    raise exception '지운 방의 로그 2개가 A에게 남아 보여야 함';
  end if;
  if (select sum(input_tokens + output_tokens) from public.generation_logs where model = 'fake:test') <> 130 then
    raise exception '사용량(토큰)은 그대로 남아야 함';
  end if;
  if exists (select 1 from public.generation_logs where model = 'fake:test'
              and (room_id is not null or message_id is not null)) then
    raise exception '지운 방의 로그는 room_id·message_id가 null이어야 함';
  end if;
  if exists (select 1 from public.generation_logs where model = 'fake:test'
              and prompt <> '{"deleted":true}'::jsonb) then
    raise exception '지운 방의 프롬프트 본문은 비워져야 함';
  end if;
  raise notice 'ok  방 삭제: 로그·토큰은 남고(room_id·message_id null), 프롬프트 본문은 비워짐';
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
do $$
begin
  if exists (select 1 from public.generation_logs where model = 'fake:test') then
    raise exception 'B는 A의 로그를 볼 수 없어야 함';
  end if;
  raise notice 'ok  지운 방의 로그도 남(B)에게는 안 보임';
end $$;

rollback;
