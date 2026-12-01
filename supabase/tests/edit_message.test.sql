-- 메시지 수정·삭제 테스트 (M1-8): edit_message — 활성 메시지만, 빈 글·글자 수, edited_at, 권한
--                                   delete_message — 보이는 답 하나만 소프트 삭제, 남은 후보 선택, 권한
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000c1', 'edit-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'edit-test-b@example.com');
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

create temp table t_room as select public.start_room('b0000000-0000-0000-0000-0000000000c1') as id;
-- 한 턴: 사용자(3) + 답장(4, 후보 0·1 — 1이 선택됨)
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb := public.begin_turn(v_room, '유자차 주세요.');
begin
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content) values
    (v_room, 4, 0, false, 'character', 'a0000000-0000-0000-0000-0000000000c1', '고르지 않은 답'),
    (v_room, 4, 1, true, 'character', 'a0000000-0000-0000-0000-0000000000c1', '고른 답');
end $$;

-- ── 내 메시지·AI 메시지·인트로 내레이션을 고치면 edited_at이 남는다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_user uuid := (select id from public.messages where room_id = v_room and seq = 3);
  v_ai uuid := (select id from public.messages where room_id = v_room and seq = 4 and is_selected);
  v_intro uuid := (select id from public.messages where room_id = v_room and seq = 1);
  v jsonb;
begin
  v := public.edit_message(v_room, v_user, E'  레몬차 주세요.\r\n ');
  if v->>'content' <> '레몬차 주세요.' or v->>'editedAt' is null then
    raise exception '내 메시지 수정 결과가 다름: %', v;
  end if;
  perform public.edit_message(v_room, v_ai, E'*웃는다.*\n좋아요.');
  if (select content from public.messages where id = v_ai) <> E'*웃는다.*\n좋아요.'
     or (select edited_at from public.messages where id = v_ai) is null then
    raise exception 'AI 메시지 수정이 저장되어야 함';
  end if;
  perform public.edit_message(v_room, v_intro, '문이 삐걱 열린다.');
  if (select edited_at from public.messages where id = v_intro) is null then
    raise exception '인트로 내레이션도 이 방 안에서는 고칠 수 있어야 함';
  end if;
  raise notice 'ok  내 메시지·AI 메시지·내레이션 수정, edited_at 기록';
end $$;

-- ── 같은 내용이면 바뀌지 않는다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_ai uuid;
  v jsonb;
begin
  insert into public.messages (room_id, seq, variant, role, character_id, content)
    values (v_room, 5, 0, 'character', 'a0000000-0000-0000-0000-0000000000c1', '그대로')
    returning id into v_ai;
  v := public.edit_message(v_room, v_ai, ' 그대로 ');
  if v->>'editedAt' is not null or (select edited_at from public.messages where id = v_ai) is not null then
    raise exception '같은 내용이면 edited_at이 남으면 안 됨';
  end if;
  raise notice 'ok  같은 내용이면 수정으로 치지 않는다';
end $$;

-- ── 빈 글·글자 수 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_user uuid := (select id from public.messages where room_id = v_room and seq = 3);
  v_ai uuid := (select id from public.messages where room_id = v_room and seq = 4 and is_selected);
begin
  begin
    perform public.edit_message(v_room, v_user, E' \n ');
    raise exception '빈 내용으로 고칠 수 있으면 안 됨';
  exception when invalid_parameter_value then null;
  end;
  begin
    perform public.edit_message(v_room, v_user, repeat('가', 2001));
    raise exception '내 메시지 2,001자가 들어가면 안 됨';
  exception when string_data_right_truncation then null;
  end;
  perform public.edit_message(v_room, v_ai, repeat('가', 4000));
  begin
    perform public.edit_message(v_room, v_ai, repeat('가', 4001));
    raise exception 'AI 메시지 4,001자가 들어가면 안 됨';
  exception when string_data_right_truncation then null;
  end;
  raise notice 'ok  빈 내용 거부, 내 메시지 2,000자·AI 메시지 4,000자';
end $$;

-- ── 고르지 않은 후보·다른 방의 메시지는 고칠 수 없다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_hidden uuid := (select id from public.messages where room_id = v_room and seq = 4 and not is_selected);
begin
  begin
    perform public.edit_message(v_room, v_hidden, '몰래');
    raise exception '고르지 않은 후보를 고칠 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  begin
    perform public.edit_message(gen_random_uuid(), v_hidden, '몰래');
    raise exception '없는 방으로 고칠 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  raise notice 'ok  활성 메시지만 고칠 수 있다';
end $$;

-- ── 삭제: 지금 보이는 답 하나만 지우고, 같은 seq의 남은 후보가 대신 선택된다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v_ai uuid := (select id from public.messages where room_id = v_room and seq = 4 and is_selected);
  v jsonb;
begin
  -- seq 4: 후보 0(고르지 않음)·1(선택). 1을 지우면 바로 앞 번호인 0이 선택된다
  v := public.delete_message(v_room, v_ai);
  if (v->>'seq')::bigint <> 4 or (v->'selected'->>'variant')::int <> 0 then
    raise exception '지운 뒤 남은 후보(0)가 골라져야 함: %', v;
  end if;
  if (select content from public.messages where room_id = v_room and seq = 4 and is_selected and deleted_at is null)
     <> '고르지 않은 답' then
    raise exception '남은 후보가 활성 경로에 있어야 함';
  end if;
  if (select deleted_at from public.messages where id = v_ai) is null then
    raise exception '지운 후보는 소프트 삭제(행은 남음)';
  end if;
  begin
    perform public.delete_message(v_room, v_ai);
    raise exception '지운 메시지를 다시 지울 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  begin
    perform public.edit_message(v_room, v_ai, '지운 뒤 고치기');
    raise exception '지운 메시지를 고칠 수 있으면 안 됨';
  exception when no_data_found then null;
  end;

  -- 마지막 후보까지 지우면 그 seq는 대화에서 빠진다
  v := public.delete_message(v_room,
    (select id from public.messages where room_id = v_room and seq = 4 and is_selected and deleted_at is null));
  if v->'selected' <> 'null'::jsonb then
    raise exception '남은 후보가 없으면 selected는 null: %', v;
  end if;
  if exists (select 1 from public.messages where room_id = v_room and seq = 4 and deleted_at is null) then
    raise exception 'seq 4는 대화에서 빠져야 함';
  end if;
  if (select count(*) from public.messages where room_id = v_room and deleted_at is null) <> 4 then
    raise exception '다른 메시지(1·2·3·5)는 그대로여야 함';
  end if;
  raise notice 'ok  삭제: 지금 보이는 답 하나만, 남은 후보가 대신 선택, 다 지우면 그 seq가 빠진다';
end $$;

-- ── 10개를 다 쓴 뒤 몇 개를 지우면 다시 생성할 수 있고, 번호는 지운 것과 겹치지 않는다 ──
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
begin
  -- seq 5(마지막 캐릭터 답)에 후보 0~9 (0이 선택)
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content)
    select v_room, 5, g, false, 'character', 'a0000000-0000-0000-0000-0000000000c1', '답 ' || g
    from generate_series(1, 9) g;
  begin
    perform public.begin_regenerate(v_room);
    raise exception '10개면 다시 생성할 수 없어야 함';
  exception when program_limit_exceeded then null;
  end;
  perform public.select_variant(v_room, 5, 9);
  v := public.delete_message(v_room,
    (select id from public.messages where room_id = v_room and seq = 5 and variant = 9));
  if (v->'selected'->>'variant')::int <> 8 then
    raise exception '9를 지우면 8이 골라져야 함: %', v;
  end if;
  v := public.begin_regenerate(v_room);
  if (v->>'variant')::int <> 10 then
    raise exception '다음 번호는 지운 9와 겹치지 않는 10이어야 함: %', v;
  end if;
  raise notice 'ok  10개를 다 써도 지우면 다시 생성할 수 있고, 번호는 겹치지 않는다';
end $$;

-- ── 남의 방 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
do $$
declare
  v_room uuid := (select id from t_room);
begin
  begin
    perform public.edit_message(v_room, gen_random_uuid(), '탈취');
    raise exception 'B가 A의 방 메시지를 고칠 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  begin
    perform public.delete_message(v_room, (select id from public.messages where room_id = v_room and seq = 3));
    raise exception 'B가 A의 방 메시지를 지울 수 있으면 안 됨';
  exception when no_data_found then null;
  end;
  raise notice 'ok  남의 방 메시지는 고치거나 지울 수 없다';
end $$;

reset role;
do $$
begin
  if (select count(*) from public.messages m join t_room r on m.room_id = r.id where m.content = '탈취') <> 0 then
    raise exception 'B 때문에 내용이 바뀌면 안 됨';
  end if;
end $$;

-- ── 로그인하지 않으면 부를 수 없다 ──
set local role anon;
do $$
begin
  begin
    perform public.edit_message((select id from t_room), gen_random_uuid(), 'x');
    raise exception 'anon이 edit_message를 부를 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  begin
    perform public.delete_message((select id from t_room), gen_random_uuid());
    raise exception 'anon이 delete_message를 부를 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  로그인하지 않으면 부를 수 없다';
end $$;

rollback;
