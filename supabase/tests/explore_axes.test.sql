-- 다시 생성 탐색 축 테스트 (M1-17): messages.style 칸(사용자가 넣을 수 있음, 객체만),
-- begin_turn의 pick 기록에 고른 답과 후보별 style이 남는다
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000e1', 'explore-test-a@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000e1', 'A');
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

-- 답 후보 3개: 기본값, 전개 속도만 바꾼 후보(고름), style이 없는 옛 답
do $$
declare
  v_room uuid := (select id from t_room);
  v jsonb;
  v_pick public.feedback_events%rowtype;
begin
  v := public.begin_turn(v_room, '유자차 주세요.');
  insert into public.messages (room_id, seq, variant, is_selected, role, character_id, content, target_chars, style) values
    (v_room, 4, 0, false, 'character', 'a0000000-0000-0000-0000-0000000000e1', '첫째 답', 800,
     '{"axis":null,"pace":0,"dialogue":0,"temperature":1}'),
    (v_room, 4, 1, true, 'character', 'a0000000-0000-0000-0000-0000000000e1', '진행한 답', 800,
     '{"axis":"pace","pace":1,"dialogue":0,"temperature":1}'),
    (v_room, 4, 2, false, 'character', 'a0000000-0000-0000-0000-0000000000e1', '옛 답', 800, null);

  v := public.begin_turn(v_room, '고마워요.');
  select * into v_pick from public.feedback_events where room_id = v_room and kind = 'pick';
  if v_pick.detail->'style'->>'axis' <> 'pace' or (v_pick.detail->'style'->>'pace')::numeric <> 1 then
    raise exception 'pick 기록에 고른 답의 style이 없음: %', v_pick.detail;
  end if;
  if (v_pick.detail->'candidates'->0->'style'->>'pace')::numeric <> 0
     or v_pick.detail->'candidates'->1->'style'->>'axis' <> 'pace'
     or jsonb_typeof(v_pick.detail->'candidates'->2->'style') <> 'null' then
    raise exception '후보별 style이 다름: %', v_pick.detail->'candidates';
  end if;
  if (v_pick.detail->>'target')::int <> 800 or jsonb_array_length(v_pick.detail->'candidates') <> 3 then
    raise exception 'M1-16 칸(target·candidates)이 그대로여야 함: %', v_pick.detail;
  end if;
  raise notice 'ok  고른 답 기록에 고른 답과 후보별 style(없으면 null)';
end $$;

-- style은 객체만
do $$
declare
  v_room uuid := (select id from t_room);
begin
  begin
    insert into public.messages (room_id, seq, role, character_id, content, style)
      values (v_room, 99, 'character', 'a0000000-0000-0000-0000-0000000000e1', '배열', '[1,2]');
    raise exception '배열 style을 막지 못함';
  exception when check_violation then null;
  end;
  raise notice 'ok  style은 JSON 객체만';
end $$;

rollback;
