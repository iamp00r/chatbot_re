-- 사용자 반응 기록 테스트 (M1-16): begin_turn(고른 답·OOC), edit_message(원문 보존), delete_message, rewind_room,
-- 목표 길이 칸, 선호 켜기/끄기 칸, 권한(남의 기록은 보이지 않고 넣을 수도 없음)
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000f1', 'feedback-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000f2', 'feedback-test-b@example.com');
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

-- 선호 반영은 기본으로 켜져 있다
do $$
begin
  if not (select learn_preferences from public.profiles where id = '00000000-0000-0000-0000-0000000000f1') then
    raise exception 'learn_preferences 기본값은 true';
  end if;
  raise notice 'ok  선호 반영은 기본으로 켜짐';
end $$;

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","role":"authenticated"}', true);

create temp table t_room as select public.start_room('b0000000-0000-0000-0000-0000000000f1') as id;

-- ── 인트로 뒤 첫 턴: 마지막이 인트로라 pick 기록 없음, OOC는 기록 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
begin
  v := public.begin_turn(v_room, '유자차 주세요. <답을 좀 짧게 해 줘> <  >');
  if (select count(*) from public.feedback_events where room_id = v_room and kind = 'pick') <> 0 then
    raise exception '인트로 답에는 pick을 남기지 않음';
  end if;
  if (select after_text from public.feedback_events where room_id = v_room and kind = 'ooc')
     is distinct from '답을 좀 짧게 해 줘' then
    raise exception 'OOC 기록이 다름: %',
      (select after_text from public.feedback_events where room_id = v_room and kind = 'ooc');
  end if;
  if (select seq from public.feedback_events where room_id = v_room and kind = 'ooc') <> (v->>'userSeq')::bigint then
    raise exception 'OOC 기록의 seq는 보낸 메시지';
  end if;
  raise notice 'ok  OOC 요청 기록, 인트로 답은 고른 답으로 세지 않음';
end $$;

-- 답 후보 3개(목표 길이가 다름), 1번 선택 → 다음 턴에 pick 기록
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
  v_pick public.feedback_events%rowtype;
begin
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content, target_chars) values
    (v_room, 4, 0, false, 'character', 'a0000000-0000-0000-0000-0000000000f1', '첫째 답입니다', 800),
    (v_room, 4, 1, true, 'character', 'a0000000-0000-0000-0000-0000000000f1', '짧은 답', 550),
    (v_room, 4, 2, false, 'character', 'a0000000-0000-0000-0000-0000000000f1', '지울 답', 1100);
  update public.messages set deleted_at = now() where room_id = v_room and seq = 4 and variant = 2;

  v := public.begin_turn(v_room, '고마워요.');
  select * into v_pick from public.feedback_events where room_id = v_room and kind = 'pick';
  if v_pick.seq <> 4 or (v_pick.detail->>'variant')::int <> 1 or (v_pick.detail->>'chars')::int <> 4
     or (v_pick.detail->>'target')::int <> 550
     or jsonb_array_length(v_pick.detail->'candidates') <> 2 then
    raise exception 'pick 기록이 다름: %', v_pick.detail;
  end if;
  if v_pick.message_id <> (select id from public.messages where room_id = v_room and seq = 4 and variant = 1) then
    raise exception 'pick의 message_id는 고른 답';
  end if;
  raise notice 'ok  후보 2개 이상에서 고른 답 기록(지운 후보 제외, 목표 길이 포함)';
end $$;

-- 후보가 하나뿐이면 pick 없음
do $$
declare
  v_room uuid := (select id from t_room);
begin
  insert into public.messages (room_id, seq, variant, role, character_id, content, target_chars)
    values (v_room, 6, 0, 'character', 'a0000000-0000-0000-0000-0000000000f1', '하나뿐인 답', 800);
  perform public.begin_turn(v_room, '그렇군요.');
  if exists (select 1 from public.feedback_events where room_id = v_room and kind = 'pick' and seq = 6) then
    raise exception '후보가 하나면 pick을 남기지 않음';
  end if;
  raise notice 'ok  후보가 하나뿐이면 고른 답으로 세지 않음';
end $$;

-- ── 수정: 원문과 고친 글이 남는다. 같은 내용이면 기록 없음 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_ai uuid := (select id from public.messages where room_id = v_room and seq = 6);
  v_e public.feedback_events%rowtype;
begin
  perform public.edit_message(v_room, v_ai, '"하나뿐인" 답');
  select * into v_e from public.feedback_events where room_id = v_room and kind = 'edit';
  if v_e.before_text <> '하나뿐인 답' or v_e.after_text <> '"하나뿐인" 답' or v_e.role <> 'character'
     or v_e.seq <> 6 or v_e.message_id <> v_ai or (v_e.detail->>'target')::int <> 800 then
    raise exception 'edit 기록이 다름: % / % / %', v_e.before_text, v_e.after_text, v_e.detail;
  end if;
  perform public.edit_message(v_room, v_ai, '"하나뿐인" 답');
  if (select count(*) from public.feedback_events where room_id = v_room and kind = 'edit') <> 1 then
    raise exception '같은 내용으로 고치면 기록하지 않음';
  end if;
  raise notice 'ok  수정하면 원문·고친 글 기록, 같은 내용이면 기록 없음';
end $$;

-- ── 삭제: 지운 글 기록 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_ai uuid := (select id from public.messages where room_id = v_room and seq = 6);
  v_e public.feedback_events%rowtype;
begin
  perform public.delete_message(v_room, v_ai);
  select * into v_e from public.feedback_events where room_id = v_room and kind = 'delete';
  if v_e.before_text <> '"하나뿐인" 답' or (v_e.detail->>'chars')::int <> 8 or v_e.seq <> 6 then
    raise exception 'delete 기록이 다름: % / %', v_e.before_text, v_e.detail;
  end if;
  raise notice 'ok  삭제하면 지운 글 기록';
end $$;

-- ── 되감기: 지운 수 기록, 되감은 뒤 다시 고르면 pick은 한 줄로 덮어씀 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_n int;
begin
  v_n := public.rewind_room(v_room, 4);
  if (select (detail->>'removed')::int from public.feedback_events where room_id = v_room and kind = 'rewind')
     <> v_n or v_n < 1 then
    raise exception 'rewind 기록이 다름';
  end if;
  -- 이제 4번이 마지막. 0번으로 바꿔 고르고 이어 말하면 같은 (방, 4) pick이 덮어써진다
  perform public.select_variant(v_room, 4, 0);
  perform public.begin_turn(v_room, '다시요.');
  if (select count(*) from public.feedback_events where room_id = v_room and kind = 'pick' and seq = 4) <> 1
     or (select (detail->>'variant')::int from public.feedback_events where room_id = v_room and kind = 'pick' and seq = 4) <> 0 then
    raise exception '되감은 뒤 다시 고르면 pick을 덮어써야 함';
  end if;
  -- 아무것도 지우지 않는 되감기는 기록하지 않음
  perform public.rewind_room(v_room, (select max(seq) from public.messages where room_id = v_room and deleted_at is null));
  if (select count(*) from public.feedback_events where room_id = v_room and kind = 'rewind') <> 1 then
    raise exception '지운 것이 없는 되감기는 기록하지 않음';
  end if;
  raise notice 'ok  되감기 기록, 다시 고르면 pick 덮어씀';
end $$;

-- ── 목표 길이 범위 ──
do $$
begin
  begin
    insert into public.messages (room_id, seq, role, character_id, content, target_chars)
      values ((select id from t_room), 99, 'character', 'a0000000-0000-0000-0000-0000000000f1', 'x', 10);
    raise exception '목표 길이 50 미만은 막아야 함';
  exception when check_violation then null;
  end;
  raise notice 'ok  목표 길이 범위(50~4000)';
end $$;

-- ── 기록은 고칠 수 없고, 지울 수는 있다(기록 지우기) ──
do $$
declare
  v_n int;
begin
  update public.feedback_events set after_text = '조작' where room_id = (select id from t_room);
  get diagnostics v_n = row_count;
  if v_n <> 0 then
    raise exception '기록은 고칠 수 없어야 함';
  end if;
exception when insufficient_privilege then
  raise notice 'ok  기록은 고칠 수 없음';
end $$;

-- ── 다른 사용자: 남의 기록이 보이지 않고, 남의 방에 넣거나 지울 수 없다 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f2","role":"authenticated"}', true);
do $$
declare
  v_n int;
begin
  if (select count(*) from public.feedback_events) <> 0 then
    raise exception 'B에게 A의 기록이 보이면 안 됨';
  end if;
  begin
    insert into public.feedback_events (owner_id, room_id, kind)
      values ('00000000-0000-0000-0000-0000000000f2', (select id from t_room), 'ooc');
    raise exception 'B가 A의 방에 기록을 넣으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.feedback_events (owner_id, room_id, kind)
      values ('00000000-0000-0000-0000-0000000000f1', (select id from t_room), 'ooc');
    raise exception 'B가 A 이름으로 기록을 넣으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  delete from public.feedback_events;
  get diagnostics v_n = row_count;
  if v_n <> 0 then
    raise exception 'B가 A의 기록을 지우면 안 됨';
  end if;
  raise notice 'ok  남의 기록은 보이지 않고 넣거나 지울 수 없음';
end $$;

-- A는 자기 기록을 지울 수 있다
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","role":"authenticated"}', true);
do $$
declare
  v_n int;
begin
  delete from public.feedback_events where owner_id = '00000000-0000-0000-0000-0000000000f1';
  get diagnostics v_n = row_count;
  if v_n < 5 then
    raise exception 'A는 자기 기록을 지울 수 있어야 함(%)', v_n;
  end if;
  raise notice 'ok  내 기록 지우기';
end $$;

-- ── 방을 지우면 그 방의 기록도 사라진다 ──
do $$
declare
  v_room uuid := (select id from t_room);
begin
  perform public.begin_turn(v_room, '<길게>');
  delete from public.rooms where id = v_room;
  reset role;
  if exists (select 1 from public.feedback_events where room_id = v_room) then
    raise exception '방을 지우면 기록도 지워져야 함';
  end if;
  raise notice 'ok  방을 지우면 그 방의 기록도 지움';
end $$;

rollback;
