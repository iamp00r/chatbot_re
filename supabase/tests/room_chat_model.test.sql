-- 채팅방 모델 선택 테스트 (M1-15): 새 방은 null(기본 모델), 허용 목록 2개만 저장, 그 밖의 값은 거절,
-- 남의 방 모델은 못 바꿈. 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'chatmodel-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'chatmodel-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000d1', 'A'),
  ('00000000-0000-0000-0000-0000000000d2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '찻집',
   E'{{char}}: 어서 오세요.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000d1', 'a0000000-0000-0000-0000-0000000000d1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);

create temp table t_room as
  select public.start_room('b0000000-0000-0000-0000-0000000000d1') as id;

-- ── 새 방은 null(기본 모델), 허용 목록 값은 저장, 다시 null로 ──
do $$
declare v_room uuid := (select id from t_room);
begin
  if (select chat_model from public.rooms where id = v_room) is not null then
    raise exception '새 방의 chat_model은 null(기본 모델)이어야 함';
  end if;
  update public.rooms set chat_model = 'anthropic:claude-sonnet-5-5' where id = v_room;
  if (select chat_model from public.rooms where id = v_room) <> 'anthropic:claude-sonnet-5-5' then
    raise exception 'Sonnet을 저장할 수 있어야 함';
  end if;
  update public.rooms set chat_model = 'google:gemini-3.5-flash' where id = v_room;
  update public.rooms set chat_model = null where id = v_room;
  raise notice 'ok  chat_model: 새 방 null, 허용 목록 2개와 null 저장';
end $$;

-- ── 허용 목록 밖의 값은 거절 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v text;
begin
  foreach v in array array['anthropic:claude-opus-5-5', 'openai:gpt-6', 'google:gemini-3.5-flash ', '']
  loop
    begin
      update public.rooms set chat_model = v where id = v_room;
      raise exception '허용 목록 밖의 값(%)은 거절돼야 함', v;
    exception when check_violation then
      null;
    end;
  end loop;
  raise notice 'ok  chat_model: 허용 목록 밖의 값은 check 제약이 거절';
end $$;

-- ── 남(B)은 A의 방 모델을 못 바꾼다(RLS: 0행) ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d2","role":"authenticated"}', true);
do $$
declare n integer;
begin
  update public.rooms set chat_model = 'anthropic:claude-sonnet-5-5' where id = (select id from t_room);
  get diagnostics n = row_count;
  if n <> 0 then
    raise exception 'B가 A의 방 모델을 바꿀 수 없어야 함';
  end if;
  raise notice 'ok  chat_model: 남의 방은 바꿀 수 없음';
end $$;

rollback;
