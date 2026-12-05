-- 작품 테스트 (M1-2): 글자 수 제약, 등장 캐릭터 권한, 링크 공유(shared_story)
-- 한 트랜잭션에서 실행하고 rollback 한다. Supabase SQL Editor에서도 실행할 수 있다.

begin;

insert into auth.users (id, email) values
  ('00000000-0000-0000-0000-0000000000c1', 'story-test-a@example.com'),
  ('00000000-0000-0000-0000-0000000000c2', 'story-test-b@example.com');
insert into public.profiles (id, nickname) values
  ('00000000-0000-0000-0000-0000000000c1', 'A'),
  ('00000000-0000-0000-0000-0000000000c2', 'B');
insert into public.characters (id, owner_id, name, example_dialogues) values
  ('50000000-0000-0000-0000-0000000000a1', '00000000-0000-0000-0000-0000000000c1', '리아', '{{char}}: 안녕'),
  ('50000000-0000-0000-0000-0000000000b1', '00000000-0000-0000-0000-0000000000c2', 'B의 비밀 캐릭터', '{{char}}: 쉿');

set local role authenticated;
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);

-- ── A: 자기 캐릭터로 작품을 만든다 ──
insert into public.stories (id, owner_id, title, world_setting, scenario, intro, intro_speaker_id)
  values ('60000000-0000-0000-0000-000000000001', '00000000-0000-0000-0000-0000000000c1',
          '비 오는 찻집', '현대 서울', '비가 와서 찻집에 들어왔다', '{{narrator}}: 문이 열린다.',
          '50000000-0000-0000-0000-0000000000a1');
insert into public.story_characters (story_id, character_id, relationship)
  values ('60000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-0000000000a1', '단골손님');
do $$ begin raise notice 'ok  A는 자기 캐릭터로 작품을 만든다(세계관·시작 상황, 캐릭터별 관계)'; end $$;

-- 남의 비공개 캐릭터는 등장시킬 수 없다(story_characters, intro_speaker_id 둘 다)
do $$
begin
  begin
    insert into public.story_characters (story_id, character_id)
      values ('60000000-0000-0000-0000-000000000001', '50000000-0000-0000-0000-0000000000b1');
    raise exception 'A: 남의 비공개 캐릭터를 등장시킬 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  begin
    update public.stories set intro_speaker_id = '50000000-0000-0000-0000-0000000000b1'
      where id = '60000000-0000-0000-0000-000000000001';
    raise exception 'A: 남의 비공개 캐릭터를 인트로 화자로 둘 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  남의 비공개 캐릭터는 등장인물·인트로 화자로 쓸 수 없다';
end $$;

-- 글자 수 제약
do $$
begin
  begin
    update public.stories set title = repeat('가', 51) where id = '60000000-0000-0000-0000-000000000001';
    raise exception '제목 51자가 들어가면 안 됨';
  exception when check_violation then null;
  end;
  begin
    update public.stories set intro = repeat('가', 2001) where id = '60000000-0000-0000-0000-000000000001';
    raise exception '인트로 2,001자가 들어가면 안 됨';
  exception when check_violation then null;
  end;
  begin
    update public.story_characters set relationship = repeat('가', 1001)
      where story_id = '60000000-0000-0000-0000-000000000001';
    raise exception '관계 1,001자가 들어가면 안 됨';
  exception when check_violation then null;
  end;
  begin
    update public.stories set tags = array['a','b','c','d','e','f'] where id = '60000000-0000-0000-0000-000000000001';
    raise exception '태그 6개가 들어가면 안 됨';
  exception when check_violation then null;
  end;
  raise notice 'ok  제목·인트로·관계 글자 수, 태그 개수 한도를 DB도 지킨다';
end $$;

-- 내 비공개 작품은 shared_story로 볼 수 있다
do $$
declare j jsonb;
begin
  j := public.shared_story('60000000-0000-0000-0000-000000000001');
  if j is null or (j->>'is_owner')::boolean is not true then raise exception 'A: 내 작품이 보여야 함'; end if;
  if jsonb_array_length(j->'characters') <> 1 then raise exception 'A: 등장 캐릭터 1명'; end if;
  if j ? 'world_setting' or j ? 'scenario' or j->'characters'->0 ? 'relationship' then
    raise exception 'shared_story는 프롬프트용 칸을 돌려주면 안 됨';
  end if;
  raise notice 'ok  shared_story: 내 작품은 보이고, 프롬프트용 칸은 빠진다';
end $$;

-- ── B: 비공개 작품은 못 보고, 링크 공유로 바뀌면 id로만 본다 ──
select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
do $$
begin
  if public.shared_story('60000000-0000-0000-0000-000000000001') is not null then
    raise exception 'B: 남의 비공개 작품이 보이면 안 됨';
  end if;
  raise notice 'ok  B는 A의 비공개 작품을 볼 수 없다';
end $$;

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c1","role":"authenticated"}', true);
update public.stories set visibility = 'unlisted' where id = '60000000-0000-0000-0000-000000000001';

select set_config('request.jwt.claims', '{"sub":"00000000-0000-0000-0000-0000000000c2","role":"authenticated"}', true);
do $$
declare j jsonb; n int;
begin
  j := public.shared_story('60000000-0000-0000-0000-000000000001');
  if j is null then raise exception 'B: 링크 공유 작품은 id로 볼 수 있어야 함'; end if;
  if (j->>'is_owner')::boolean then raise exception 'B: 소유자가 아님'; end if;
  if j->'characters'->0->>'name' <> '리아' then raise exception 'B: 등장 캐릭터 이름이 보여야 함'; end if;
  if j->'characters'->0 ? 'example_dialogues' then raise exception 'B: 캐릭터 상세는 빠져야 함'; end if;
  -- 목록으로 훑기는 여전히 막혀 있다
  if (select count(*) from public.stories where owner_id is not null) <> 0 then raise exception 'B: 테이블 조회로는 안 보여야 함'; end if;
  if (select count(*) from public.characters where owner_id <> '00000000-0000-0000-0000-0000000000c2') <> 0 then
    raise exception 'B: A의 캐릭터 행은 안 보여야 함';
  end if;
  -- 고칠 수도 없다
  update public.stories set title = '탈취' where id = '60000000-0000-0000-0000-000000000001';
  get diagnostics n = row_count;
  if n <> 0 then raise exception 'B: 링크 공유 작품을 고칠 수 있으면 안 됨'; end if;
  raise notice 'ok  링크 공유: B는 id로 표시용 정보만 보고, 목록 조회·수정은 못 한다';
end $$;

-- ── 로그인 안 함: shared_story 실행 권한 없음 ──
reset role;
set local role anon;
select set_config('request.jwt.claims', '', true);
do $$
begin
  begin
    perform public.shared_story('60000000-0000-0000-0000-000000000001');
    raise exception 'anon: shared_story를 부를 수 있으면 안 됨';
  exception when insufficient_privilege then null;
  end;
  raise notice 'ok  로그인하지 않으면 링크 공유 작품도 볼 수 없다';
end $$;

reset role;
rollback;
