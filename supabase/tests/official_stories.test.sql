-- 기본(공식) 작품 테스트 (M2.5-1): 누구나 읽고 대화를 시작, 아무도 고치거나 지우거나 만들 수 없다
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000f1', 'official-test-a@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000f1', 'A');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000f1","role":"authenticated"}', true);

-- ── 읽기: 공식 작품 2개, 캐릭터 2명, 등장 캐릭터 연결, 작품 보기 함수 ──
do $$
declare v jsonb;
begin
  -- M3-A: 1:1 작품 2개(unlisted, 홈에서 내림) + 둘이 함께 나오는 작품 1개(public)
  if (select count(*) from public.stories where owner_id is null) <> 3 then
    raise exception '공식 작품 3개가 보여야 함';
  end if;
  if (select array_agg(id order by id) from public.stories where owner_id is null and visibility = 'public')
     <> array['0f1c1a10-0000-4000-8000-000000000103'::uuid] then
    raise exception '홈에 보일(public) 공식 작품은 합친 작품 하나여야 함';
  end if;
  if (select count(*) from public.characters where owner_id is null) <> 2 then
    raise exception '공식 캐릭터 2명이 보여야 함';
  end if;
  if (select count(*) from public.story_characters
      where story_id in ('0f1c1a10-0000-4000-8000-000000000101', '0f1c1a10-0000-4000-8000-000000000102')) <> 2 then
    raise exception '공식 작품의 등장 캐릭터가 보여야 함';
  end if;
  v := public.shared_story('0f1c1a10-0000-4000-8000-000000000101');
  if v is null or not (v->>'is_official')::boolean or (v->>'is_owner')::boolean
     or v->'owner_nickname' <> 'null'::jsonb or jsonb_array_length(v->'characters') <> 1 then
    raise exception '작품 보기: 공식, 내 것 아님, 만든 사람 없음, 캐릭터 1명이어야 함: %', v;
  end if;
  raise notice 'ok  공식 작품·캐릭터를 누구나 읽는다(작품 보기 is_official)';
end $$;

-- ── 대화 시작: 내 방이 생기고 인트로가 들어간다 ──
do $$
declare v_room uuid := public.start_room('0f1c1a10-0000-4000-8000-000000000101');
begin
  if (select owner_id from public.rooms where id = v_room) <> '00000000-0000-0000-0000-0000000000f1' then
    raise exception '방 주인은 나';
  end if;
  if (select count(*) from public.messages where room_id = v_room) <> 4 then
    raise exception '인트로 4줄이 메시지로 들어가야 함';
  end if;
  if not exists (select 1 from public.mem_nodes where room_id = v_room and character_id = '0f1c1a10-0000-4000-8000-000000000001') then
    raise exception '기억 그래프에 캐릭터 노드가 생겨야 함';
  end if;
  raise notice 'ok  공식 작품으로 대화를 시작한다(방·인트로·기억 노드)';
end $$;

-- ── 고치기·지우기: 아무 일도 일어나지 않는다(RLS가 행을 걸러 0행) ──
do $$
declare n int;
begin
  update public.stories set title = '바꿈' where id = '0f1c1a10-0000-4000-8000-000000000101';
  get diagnostics n = row_count;
  if n <> 0 then raise exception '공식 작품을 고칠 수 없어야 함'; end if;
  update public.characters set name = '바꿈' where id = '0f1c1a10-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  if n <> 0 then raise exception '공식 캐릭터를 고칠 수 없어야 함'; end if;
  update public.story_characters set relationship = '바꿈' where story_id = '0f1c1a10-0000-4000-8000-000000000101';
  get diagnostics n = row_count;
  if n <> 0 then raise exception '공식 작품의 관계를 고칠 수 없어야 함'; end if;
  delete from public.stories where id = '0f1c1a10-0000-4000-8000-000000000101';
  get diagnostics n = row_count;
  if n <> 0 then raise exception '공식 작품을 지울 수 없어야 함'; end if;
  delete from public.characters where id = '0f1c1a10-0000-4000-8000-000000000001';
  get diagnostics n = row_count;
  if n <> 0 then raise exception '공식 캐릭터를 지울 수 없어야 함'; end if;
  raise notice 'ok  공식 작품·캐릭터·관계는 고치거나 지울 수 없다';
end $$;

-- ── 만들기·가로채기: 주인 없는 행을 만들거나 내 것을 주인 없게 바꿀 수 없다 ──
do $$
begin
  begin
    insert into public.stories (owner_id, title, intro) values (null, '가짜 공식', '{{char}}: 안녕');
    raise exception '주인 없는 작품을 만들 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.characters (owner_id, name, example_dialogues) values (null, '가짜', '{{char}}: 안녕');
    raise exception '주인 없는 캐릭터를 만들 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  begin
    insert into public.story_characters (story_id, character_id)
      values ('0f1c1a10-0000-4000-8000-000000000101', '0f1c1a10-0000-4000-8000-000000000002');
    raise exception '공식 작품에 캐릭터를 넣을 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  공식 행은 사용자가 만들 수 없다';
end $$;

do $$
declare v_id uuid;
begin
  insert into public.stories (owner_id, title, intro)
    values ('00000000-0000-0000-0000-0000000000f1', '내 작품', '{{char}}: 안녕') returning id into v_id;
  begin
    update public.stories set owner_id = null where id = v_id;
    raise exception '내 작품을 공식으로 바꿀 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  내 작품을 주인 없게(공식으로) 바꿀 수 없다';
end $$;

rollback;
