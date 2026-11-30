-- 턴 시작 테스트 (M1-5): begin_turn — 사용자 메시지 저장, 답장 seq 예약, 권한·입력 검사
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000f1', 'turn-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000f2', 'turn-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000f1', 'A'),
  ('00000000-0000-0000-0000-0000000000f2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000f1', '00000000-0000-0000-0000-0000000000f1', '찻집',
   E'{{narrator}}: 문이 열린다.\n{{char}}: 어서 오세요.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000f1', 'a0000000-0000-0000-0000-0000000000f1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","role":"authenticated"}', true);

create temp table t_room as select public.start_room('b0000000-0000-0000-0000-0000000000f1') as id;

-- ── 사용자 메시지 저장 + 답장 seq 예약 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb := public.begin_turn(v_room, E'  안녕하세요?\n ');
  v_msg record;
begin
  -- 인트로 2줄(seq 1~2) 다음이므로 사용자 3, 답장 4
  if (v->>'userSeq')::bigint <> 3 or (v->>'replySeq')::bigint <> 4 then
    raise exception 'seq가 다름: %', v;
  end if;
  if (select next_seq from public.rooms where id = v_room) <> 5 then
    raise exception 'next_seq는 답장 다음(5)이어야 함';
  end if;
  select * into v_msg from public.messages where id = (v->>'userMessageId')::uuid;
  if v_msg.role <> 'user' or v_msg.seq <> 3 or v_msg.content <> '안녕하세요?'
     or v_msg.present_character_ids <> '{a0000000-0000-0000-0000-0000000000f1}' then
    raise exception '사용자 메시지가 다름: % % %', v_msg.role, v_msg.seq, v_msg.content;
  end if;
  if exists (select 1 from public.messages where room_id = v_room and seq = 4) then
    raise exception '답장은 예약만 하고 저장하지 않음';
  end if;
  raise notice 'ok  사용자 메시지 저장(앞뒤 공백 정리), 답장 seq 예약';
end $$;

-- ── 사용자 메시지 없이(이어 말하기) 답장 seq만 예약 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb := public.begin_turn(v_room);
begin
  if (v->>'replySeq')::bigint <> 5 or v->>'userMessageId' is not null or v->>'userSeq' is not null then
    raise exception '답장만 예약해야 함: %', v;
  end if;
  if (select next_seq from public.rooms where id = v_room) <> 6 then
    raise exception 'next_seq는 6이어야 함';
  end if;
  raise notice 'ok  메시지 없이 부르면 답장 seq만 예약';
end $$;

-- ── 빈 메시지·2,000자 초과는 거부하고 seq도 그대로 ──
do $$
declare v_room uuid := (select id from t_room);
begin
  begin
    perform public.begin_turn(v_room, '   ');
    raise exception '빈 메시지를 받으면 안 됨';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.begin_turn(v_room, repeat('가', 2001));
    raise exception '2,000자 초과를 받으면 안 됨';
  exception when string_data_right_truncation then null;
  end;
  if (select next_seq from public.rooms where id = v_room) <> 6 then
    raise exception '거부된 요청이 seq를 올리면 안 됨';
  end if;
  perform public.begin_turn(v_room, repeat('가', 2000));
  raise notice 'ok  빈 메시지·2,000자 초과 거부, 2,000자는 허용';
end $$;

-- ── 남의 방에는 쓸 수 없다 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f2","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.begin_turn((select id from t_room), '끼어들기');
    raise exception 'B가 A의 방에 메시지를 쓸 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  raise notice 'ok  남의 방에는 쓸 수 없다';
end $$;

-- ── 로그인하지 않으면 함수를 부를 수 없다 ──
reset role;
set local role anon;
do $$
begin
  begin
    perform public.begin_turn('b0000000-0000-0000-0000-0000000000f1', 'x');
    raise exception 'anon이 begin_turn을 부를 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  로그인하지 않으면 부를 수 없다';
end $$;

rollback;
