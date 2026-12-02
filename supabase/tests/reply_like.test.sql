-- 답 좋아요 테스트 (M1-18): toggle_like 누르기·취소, 답 하나에 하나, 캐릭터 답(인트로 제외)만, 남의 방은 안 됨
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'like-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'like-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000d1', 'A'),
  ('00000000-0000-0000-0000-0000000000d2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '찻집',
   E'{{narrator}}: 문이 열린다.\n{{char}}: 어서 오세요.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000d1', 'a0000000-0000-0000-0000-0000000000d1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);

create temp table t_room as select public.start_room('b0000000-0000-0000-0000-0000000000d1') as id;

do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
  v_like public.feedback_events%rowtype;
  v_ai uuid;
  v_intro uuid;
begin
  v := public.begin_turn(v_room, '유자차 주세요.');
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content, target_chars, style) values
    (v_room, 4, 0, false, 'character', 'a0000000-0000-0000-0000-0000000000d1', '첫째 답', 800,
     '{"axis":null,"lengthFactor":1,"pace":0,"dialogue":0}'),
    (v_room, 4, 1, true, 'character', 'a0000000-0000-0000-0000-0000000000d1', '진행한 답', 560,
     '{"axis":"random","lengthFactor":0.7,"pace":1,"dialogue":0}');
  select id into v_ai from public.messages where room_id = v_room and seq = 4 and variant = 1;

  -- 누르면 기록(좋아요한 답·후보들)
  v := public.toggle_like(v_room, v_ai);
  if (v->>'liked')::boolean is not true then raise exception '좋아요가 눌리지 않음: %', v; end if;
  select * into v_like from public.feedback_events where message_id = v_ai and kind = 'like';
  if v_like.seq <> 4 or v_like.detail->'style'->>'pace' <> '1'
     or (v_like.detail->>'target')::int <> 560
     or jsonb_array_length(v_like.detail->'candidates') <> 2 then
    raise exception '좋아요 기록이 다름: %', v_like.detail;
  end if;
  raise notice 'ok  좋아요: 좋아요한 답의 style·target과 그 자리 후보들을 기록';

  -- 다시 누르면 취소
  v := public.toggle_like(v_room, v_ai);
  if (v->>'liked')::boolean is not false
     or exists (select 1 from public.feedback_events where message_id = v_ai and kind = 'like') then
    raise exception '다시 누르면 지워져야 함';
  end if;
  raise notice 'ok  다시 누르면 취소';

  -- 답 하나에 하나(유니크)
  v := public.toggle_like(v_room, v_ai);
  begin
    insert into public.feedback_events (owner_id, room_id, message_id, seq, kind, role)
    values ('00000000-0000-0000-0000-0000000000d1', v_room, v_ai, 4, 'like', 'character');
    raise exception '같은 답에 좋아요 두 개를 막지 못함';
  exception when unique_violation then null;
  end;
  raise notice 'ok  답 하나에 좋아요 하나';

  -- 인트로·내 메시지에는 안 됨
  select id into v_intro from public.messages where room_id = v_room and seq = 2;
  begin
    perform public.toggle_like(v_room, v_intro);
    raise exception '인트로 답에 좋아요가 됨';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.toggle_like(v_room, (select id from public.messages where room_id = v_room and role = 'user' limit 1));
    raise exception '내 메시지에 좋아요가 됨';
  exception when sqlstate '22023' then null;
  end;
  raise notice 'ok  캐릭터 답(인트로 제외)에만';
end $$;

-- 남(B)은 A의 방 답에 좋아요를 누를 수 없다
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d2","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.toggle_like((select id from t_room),
      (select id from public.messages where room_id = (select id from t_room) and seq = 4 and variant = 1));
    raise exception 'B가 A의 방에 좋아요를 누름';
  exception when sqlstate 'P0002' then null;
  end;
  raise notice 'ok  남의 방 답에는 좋아요를 누를 수 없음';
end $$;

rollback;
