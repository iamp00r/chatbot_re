-- 기억 그래프 테스트 (M2 묶음 D, M2-9): set_node_layout(위치 저장)·room_memory_view의 layout·layout 제약
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000d1', 'graph-a@example.com'),
  ('00000000-0000-0000-0000-0000000000d2', 'graph-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000d1', '에이'),
  ('00000000-0000-0000-0000-0000000000d2', '비');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('a0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '리아', '{{char}}: 안녕');
insert into public.stories (id, owner_id, title, intro) values
  ('b0000000-0000-0000-0000-0000000000d1', '00000000-0000-0000-0000-0000000000d1', '시계탑',
   E'{{char}}: 왔구나.');
insert into public.story_characters (story_id, character_id) values
  ('b0000000-0000-0000-0000-0000000000d1', 'a0000000-0000-0000-0000-0000000000d1');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d1","role":"authenticated"}', true);
create temp table t_room as
  select public.start_room('b0000000-0000-0000-0000-0000000000d1', null) as id;

do $$
declare
  v_room uuid := (select id from t_room);
  v_char uuid := (select id from public.mem_nodes where room_id = v_room and kind = 'character');
  v_user uuid := (select id from public.mem_nodes where room_id = v_room and kind = 'user');
  v_n int;
  v_view jsonb;
begin
  v_n := public.set_node_layout(v_room, jsonb_build_object(
    v_char::text, jsonb_build_object('x', 120.37, 'y', -40),
    v_user::text, jsonb_build_object('x', 0, 'y', 0)));
  if v_n <> 2 then raise exception 'FAIL 저장 개수 %', v_n; end if;
  if (select layout from public.mem_nodes where id = v_char) <> '{"x":120.4,"y":-40}'::jsonb then
    raise exception 'FAIL 저장 값 %', (select layout from public.mem_nodes where id = v_char);
  end if;
  if (select locked from public.mem_nodes where id = v_char) then
    raise exception 'FAIL 위치를 옮겼는데 잠김';
  end if;
  if exists (select 1 from public.memory_ops where room_id = v_room) then
    raise exception 'FAIL 위치 저장이 기록에 남음';
  end if;
  raise notice 'ok  위치를 한 번에 저장(소수 한 자리), 잠그지 않고 기록도 남기지 않는다';

  v_view := public.room_memory_view(v_room);
  if not exists (select 1 from jsonb_array_elements(v_view -> 'nodes') n
                  where n ->> 'id' = v_char::text and n -> 'layout' = '{"x":120.4,"y":-40}'::jsonb) then
    raise exception 'FAIL room_memory_view layout';
  end if;
  raise notice 'ok  room_memory_view 노드에 layout이 있다';

  perform public.set_node_layout(v_room, jsonb_build_object(v_char::text, null));
  if (select layout from public.mem_nodes where id = v_char) is not null then
    raise exception 'FAIL null로 되돌리기';
  end if;
  raise notice 'ok  null이면 자동 배치로 되돌린다';

  -- 다른 방 노드 id는 무시(0개)
  if public.set_node_layout(v_room, jsonb_build_object(gen_random_uuid()::text,
       jsonb_build_object('x', 1, 'y', 1))) <> 0 then
    raise exception 'FAIL 없는 노드';
  end if;
  begin
    perform public.set_node_layout(v_room, jsonb_build_object(v_char::text, jsonb_build_object('x', 'a', 'y', 1)));
    raise exception 'FAIL 숫자가 아닌 위치';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.set_node_layout(v_room, jsonb_build_object(v_char::text, jsonb_build_object('x', 1e9, 'y', 1)));
    raise exception 'FAIL 너무 먼 위치';
  exception when sqlstate '22023' then null;
  end;
  begin
    perform public.set_node_layout(v_room, jsonb_build_object('not-a-uuid', jsonb_build_object('x', 1, 'y', 1)));
    raise exception 'FAIL uuid가 아닌 키';
  exception when sqlstate '22023' then null;
  end;
  raise notice 'ok  없는 노드는 무시, 숫자가 아니거나 너무 먼 위치·잘못된 id는 거절';
end $$;

-- 남(B)은 A의 방 노드 위치를 바꿀 수 없다(RLS — 0개)
reset role;
grant select on t_room to authenticated;
set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000d2","role":"authenticated"}', true);
do $$
declare
  v_room uuid := (select id from t_room);
begin
  begin
    perform public.set_node_layout(v_room, '{}'::jsonb);
    raise exception 'FAIL 남의 방';
  exception when sqlstate 'P0002' then null;
  end;
  raise notice 'ok  남의 방에는 쓸 수 없다';
end $$;
reset role;

-- 로그인하지 않으면 부를 수 없다
set local role anon;
do $$
begin
  begin
    perform public.set_node_layout('00000000-0000-0000-0000-000000000000', '{}'::jsonb);
    raise exception 'FAIL anon';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  로그인하지 않으면 부를 수 없다';
end $$;
reset role;

-- 제약: layout은 {x, y} 숫자만
do $$
begin
  begin
    update public.mem_nodes set layout = '{"x":1}' where room_id = (select id from t_room);
    raise exception 'FAIL layout 모양';
  exception when check_violation then null;
  end;
  begin
    update public.mem_nodes set layout = '{"x":1,"y":2,"z":3}' where room_id = (select id from t_room);
    raise exception 'FAIL layout 다른 키';
  exception when check_violation then null;
  end;
  raise notice 'ok  layout은 {x, y} 숫자만';
end $$;

-- 관계 변화 이력(20261204000001): room_memory_view 관계에 supersededBy·validFromSeq·validToSeq
do $$
declare
  v_room uuid := (select id from t_room);
  v_char uuid := (select id from public.mem_nodes where room_id = v_room and kind = 'character');
  v_user uuid := (select id from public.mem_nodes where room_id = v_room and kind = 'user');
  v_new uuid;
  v_old uuid;
  v_edges jsonb;
begin
  insert into public.mem_edges (room_id, src, dst, relation, affinity, origin, valid_from_seq)
    values (v_room, v_char, v_user, '단골 손님', 30, 'auto', 3) returning id into v_new;
  insert into public.mem_edges (room_id, src, dst, relation, affinity, origin, status,
                                superseded_by, valid_from_seq, valid_to_seq)
    values (v_room, v_char, v_user, '경계', -10, 'auto', 'superseded', v_new, 1, 3) returning id into v_old;
  v_edges := public.room_memory_view(v_room) -> 'edges';
  if not exists (select 1 from jsonb_array_elements(v_edges) e
                  where e ->> 'id' = v_old::text and e ->> 'supersededBy' = v_new::text
                    and (e ->> 'validFromSeq')::int = 1 and (e ->> 'validToSeq')::int = 3) then
    raise exception 'FAIL 이전 관계 이력 %', v_edges;
  end if;
  if not exists (select 1 from jsonb_array_elements(v_edges) e
                  where e ->> 'id' = v_new::text and e -> 'supersededBy' = 'null'::jsonb
                    and (e ->> 'validFromSeq')::int = 3 and e -> 'validToSeq' = 'null'::jsonb) then
    raise exception 'FAIL 현재 관계 이력 %', v_edges;
  end if;
  raise notice 'ok  room_memory_view 관계에 대체·유효 구간이 있다';
end $$;

rollback;
