-- 재생성·스와이프 테스트 (M1-7): intro_last_seq, begin_regenerate, select_variant
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'regen-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000e2', 'regen-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000e1', 'A'),
  ('00000000-0000-0000-0000-0000000000e2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000e1', '00000000-0000-0000-0000-0000000000e1', '찻집',
   E'{{narrator}}: 문이 열린다.\n{{char}}: 어서 오세요.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000e1', 'a0000000-0000-0000-0000-0000000000e1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e1","role":"authenticated"}', true);

create temp table t_room as select public.start_room('b0000000-0000-0000-0000-0000000000e1') as id;

-- ── 인트로 경계: 인트로 2줄이면 intro_last_seq = 2, 인트로 인사는 다시 만들 수 없다 ──
do $$
declare v_room uuid := (select id from t_room);
begin
  if (select intro_last_seq from public.rooms where id = v_room) <> 2 then
    raise exception 'intro_last_seq는 인트로 마지막 seq(2)여야 함';
  end if;
  begin
    perform public.begin_regenerate(v_room);
    raise exception '인트로 인사를 다시 만들 수 있으면 안 됨';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'ok  인트로 경계 기록, 인트로 인사는 재생성 불가';
end $$;

-- 한 턴: 사용자(3) + 답장(4, variant 0)
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb := public.begin_turn(v_room, '유자차 주세요.');
begin
  insert into public.messages (room_id, seq, role, character_id, content)
    values (v_room, (v->>'replySeq')::bigint, 'character', 'a0000000-0000-0000-0000-0000000000e1', '첫 답');
end $$;

-- ── 마지막 캐릭터 답이면 다음 variant를 예약한다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb := public.begin_regenerate(v_room);
begin
  if (v->>'seq')::bigint <> 4 or (v->>'variant')::int <> 1
     or (v->>'characterId')::uuid <> 'a0000000-0000-0000-0000-0000000000e1' then
    raise exception '재생성 예약이 다름: %', v;
  end if;
  -- 서버가 하는 순서: 새 변형을 선택 안 된 채로 넣고, 선택을 옮긴다
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content)
    values (v_room, 4, 1, false, 'character', 'a0000000-0000-0000-0000-0000000000e1', '둘째 답');
  perform public.select_variant(v_room, 4, 1);
  if (select content from public.messages where room_id = v_room and seq = 4 and is_selected) <> '둘째 답'
     or (select count(*) from public.messages where room_id = v_room and seq = 4 and is_selected) <> 1 then
    raise exception '새 변형이 선택되어야 하고, 선택은 하나여야 함';
  end if;
  raise notice 'ok  재생성: 같은 seq에 다음 variant, 새 변형이 선택된다';
end $$;

-- ── 좌우 고르기: 앞 변형으로 돌아가면 저장된다 ──
do $$
declare v_room uuid := (select id from t_room);
begin
  perform public.select_variant(v_room, 4, 0);
  if (select content from public.messages where room_id = v_room and seq = 4 and is_selected) <> '첫 답' then
    raise exception '고른 변형(0)이 선택되어야 함';
  end if;
  -- 이미 선택된 것을 다시 골라도 그대로
  perform public.select_variant(v_room, 4, 0);
  if (select count(*) from public.messages where room_id = v_room and seq = 4 and is_selected) <> 1 then
    raise exception '같은 것을 다시 골라도 선택은 하나';
  end if;
  begin
    perform public.select_variant(v_room, 4, 7);
    raise exception '없는 변형을 고를 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  raise notice 'ok  변형 고르기가 저장되고, 없는 변형은 거부';
end $$;

-- ── 변형은 10개까지 ──
do $$
declare v_room uuid := (select id from t_room);
begin
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content)
    select v_room, 4, g, false, 'character', 'a0000000-0000-0000-0000-0000000000e1', '답 ' || g
    from generate_series(2, 9) g;
  begin
    perform public.begin_regenerate(v_room);
    raise exception '변형이 10개면 더 만들 수 없어야 함';
  exception when program_limit_exceeded then null;
  end;
  raise notice 'ok  같은 seq의 변형은 10개까지';
end $$;

-- ── 마지막이 아닌 답은 고를 수도, 다시 만들 수도 없다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb := public.begin_turn(v_room, '다음 말');
begin
  -- 사용자 메시지(5)가 마지막: 재생성 불가
  begin
    perform public.begin_regenerate(v_room);
    raise exception '마지막이 사용자 메시지면 재생성할 수 없어야 함';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.select_variant(v_room, 4, 1);
    raise exception '마지막이 아닌 seq에서 고를 수 있으면 안 됨';
  exception when invalid_parameter_value then null;
  end;
  raise notice 'ok  마지막 캐릭터 답이 아니면 재생성·고르기 불가';
end $$;

-- ── 남의 방 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000e2","role":"authenticated"}', true);
do $$
declare v_room uuid := (select id from t_room);
begin
  begin
    perform public.begin_regenerate(v_room);
    raise exception 'B가 A의 방을 재생성할 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  begin
    perform public.select_variant(v_room, 4, 0);
    raise exception 'B가 A의 방에서 고를 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  raise notice 'ok  남의 방은 재생성·고르기 불가';
end $$;

-- ── 로그인하지 않으면 부를 수 없다 ──
reset role;
set local role anon;
do $$
begin
  begin
    perform public.begin_regenerate((select id from t_room));
    raise exception 'anon이 begin_regenerate를 부를 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  로그인하지 않으면 부를 수 없다';
end $$;

rollback;
