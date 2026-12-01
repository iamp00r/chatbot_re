-- 되감기 테스트 (M1-9): rewind_room — 뒤의 메시지(후보 포함) 소프트 삭제, 위치 되돌리기, 권한
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000b1', 'rewind-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000b2', 'rewind-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000b1', 'A'),
  ('00000000-0000-0000-0000-0000000000b2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000b1', '찻집',
   E'{{narrator}}: 문이 열린다.\n{{char}}: 어서 오세요.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000b1', 'a0000000-0000-0000-0000-0000000000b1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b1","role":"authenticated"}', true);

create temp table t_room as select public.start_room('b0000000-0000-0000-0000-0000000000b1') as id;
-- 인트로(1·2) + 두 턴: 3(나) 4(답, 후보 2개) 5(나) 6(답)
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
begin
  v := public.begin_turn(v_room, '첫 말');
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content) values
    (v_room, 4, 0, false, 'character', 'a0000000-0000-0000-0000-0000000000b1', '첫 답 0'),
    (v_room, 4, 1, true, 'character', 'a0000000-0000-0000-0000-0000000000b1', '첫 답 1');
  v := public.begin_turn(v_room, '둘째 말');
  insert into public.messages (room_id, seq, role, character_id, content) values
    (v_room, 6, 'character', 'a0000000-0000-0000-0000-0000000000b1', '둘째 답');
end $$;

-- ── 4로 되감으면 5·6이 사라지고, 4와 그 후보는 남는다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_count int;
begin
  update public.rooms set extracted_upto_seq = 6, summary_upto_seq = 5 where id = v_room;
  v_count := public.rewind_room(v_room, 4);
  if v_count <> 2 then
    raise exception '지운 메시지는 2개(5·6)여야 함: %', v_count;
  end if;
  if (select string_agg(seq::text, ',' order by seq) from public.messages
       where room_id = v_room and is_selected and deleted_at is null) <> '1,2,3,4' then
    raise exception '활성 경로는 1~4여야 함';
  end if;
  if (select count(*) from public.messages where room_id = v_room and seq = 4 and deleted_at is null) <> 2 then
    raise exception '되감은 지점(4)의 후보는 남아야 함';
  end if;
  if (select count(*) from public.messages where room_id = v_room and seq > 4) <> 2 then
    raise exception '소프트 삭제: 행은 남아 있어야 함';
  end if;
  if (select extracted_upto_seq from public.rooms where id = v_room) <> 4
     or (select summary_upto_seq from public.rooms where id = v_room) <> 4 then
    raise exception '추출·요약 위치는 4 이하로 돌아가야 함';
  end if;
  raise notice 'ok  4로 되감기: 뒤의 메시지만 소프트 삭제, 그 지점의 후보는 남음, 추출·요약 위치도 되돌림';
end $$;

-- ── 되감은 뒤 다시 말하면 새 번호(7·8)로 이어지고, 4는 다시 생성할 수 있다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
begin
  v := public.begin_regenerate(v_room);
  if (v->>'seq')::bigint <> 4 then
    raise exception '되감은 지점의 캐릭터 답(4)을 다시 생성할 수 있어야 함: %', v;
  end if;
  v := public.begin_turn(v_room, '다시 이어서');
  if (v->>'userSeq')::bigint <> 7 or (v->>'replySeq')::bigint <> 8 then
    raise exception '새 메시지는 지운 seq 뒤 번호(7·8)여야 함: %', v;
  end if;
  raise notice 'ok  되감은 뒤 이어 말하기·다시 생성';
end $$;

-- ── 인트로까지 되감을 수 있고, 지운 메시지나 없는 seq로는 되감을 수 없다 ──
do $$
declare
  v_room uuid := (select id from t_room);
begin
  begin
    perform public.rewind_room(v_room, 5);
    raise exception '지운 메시지(5)로 되감을 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  begin
    perform public.rewind_room(v_room, 99);
    raise exception '없는 seq로 되감을 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  perform public.rewind_room(v_room, 1);
  if (select count(*) from public.messages where room_id = v_room and deleted_at is null) <> 1 then
    raise exception '인트로 첫 줄(1)만 남아야 함';
  end if;
  raise notice 'ok  인트로까지 되감기, 지운·없는 seq는 거부';
end $$;

-- ── 남의 방 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000b2","role":"authenticated"}', true);
do $$
begin
  begin
    perform public.rewind_room((select id from t_room), 1);
    raise exception 'B가 A의 방을 되감을 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  raise notice 'ok  남의 방은 되감을 수 없다';
end $$;

-- ── 로그인하지 않으면 부를 수 없다 ──
reset role;
set local role anon;
do $$
begin
  begin
    perform public.rewind_room((select id from t_room), 1);
    raise exception 'anon이 rewind_room을 부를 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  로그인하지 않으면 부를 수 없다';
end $$;

rollback;
