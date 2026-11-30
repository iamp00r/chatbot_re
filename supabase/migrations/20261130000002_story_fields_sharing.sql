-- M1-2 (#27) 작품 만들기 — 칸 나누기, 글자 수 제약, 링크 공유, 등장 캐릭터 권한
--
-- 1) world_setting 한 칸에 섞여 있던 "세계관 / 시작 상황 / 나와 캐릭터의 관계"를 나눈다(M1-1 2차 검수 결정).
--    world_setting은 세계관만, scenario는 시작 상황. 관계는 "나와 그 캐릭터" 사이라 등장 캐릭터마다 따로
--    story_characters.relationship에 둔다(M1-2 검수: 다인캐에서 캐릭터별로 적게). 셋 다 선택.
--    인트로는 필수(기존 not null)이고, 예시 대화와 같은 줄 단위 형식({{narrator}}: / {{char}}: / {{user}}:)으로 저장한다.
-- 2) 칸별 글자 수 한도를 DB에도 둔다(앱 검증을 우회한 직접 쓰기 방어). 값은 src/lib/stories/fields.ts와 같다.
-- 3) 링크 공유(unlisted): 심사 없이, 주소(작품 id)를 아는 로그인 사용자만 볼 수 있다.
--    목록 조회(select *)로 남의 링크 공유 작품을 훑을 수 없게 테이블 RLS는 그대로 두고,
--    id를 받아 하나만 돌려주는 함수 public.shared_story(id)로 연다.
-- 4) story_characters·intro_speaker_id에는 "내가 쓸 수 있는 캐릭터"(내 것 또는 공개·승인)만 넣는다.
--    이전 정책은 작품 소유만 확인해서, 남의 비공개 캐릭터 id를 넣을 수 있었다.

-- ───────────── 1) 칸 추가 ─────────────
alter table public.stories
  add column if not exists scenario text;       -- 시작 상황 (프롬프트용)
alter table public.story_characters
  add column if not exists relationship text;   -- 나(사용자)와 이 캐릭터의 관계 (프롬프트용)
-- 이 PR의 첫 초안은 stories.relationship에 두었다. 초안을 이미 적용한 DB에서도 같은 결과가 되게 지운다.
alter table public.stories drop column if exists relationship;

-- ───────────── 2) 글자 수 제약 ─────────────
alter table public.stories drop constraint if exists stories_title_len;
alter table public.stories add constraint stories_title_len
  check (char_length(title) between 1 and 50);
alter table public.stories drop constraint if exists stories_description_len;
alter table public.stories add constraint stories_description_len
  check (char_length(description) <= 500);
alter table public.stories drop constraint if exists stories_world_setting_len;
alter table public.stories add constraint stories_world_setting_len
  check (char_length(world_setting) <= 2000);
alter table public.stories drop constraint if exists stories_scenario_len;
alter table public.stories add constraint stories_scenario_len
  check (char_length(scenario) <= 1000);
alter table public.story_characters drop constraint if exists story_characters_relationship_len;
alter table public.story_characters add constraint story_characters_relationship_len
  check (char_length(relationship) <= 1000);
alter table public.stories drop constraint if exists stories_intro_len;
alter table public.stories add constraint stories_intro_len
  check (char_length(intro) between 1 and 2000);
alter table public.stories drop constraint if exists stories_tags_count;
alter table public.stories add constraint stories_tags_count
  check (cardinality(tags) <= 5);

-- ───────────── 4) 등장 캐릭터 권한 ─────────────
create or replace function private.can_use_character(p_character_id uuid)
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select 1 from public.characters c
    where c.id = p_character_id
      and (
        c.owner_id = (select auth.uid())
        or (c.visibility = 'public' and c.review_status = 'approved')
      )
  );
$$;
revoke all on function private.can_use_character(uuid) from public;
grant execute on function private.can_use_character(uuid) to authenticated;

drop policy if exists story_characters_insert on public.story_characters;
create policy story_characters_insert on public.story_characters
  for insert to authenticated
  with check (private.owns_story(story_id) and private.can_use_character(character_id));
drop policy if exists story_characters_update on public.story_characters;
create policy story_characters_update on public.story_characters
  for update to authenticated
  using (private.owns_story(story_id))
  with check (private.owns_story(story_id) and private.can_use_character(character_id));

drop policy if exists stories_insert on public.stories;
create policy stories_insert on public.stories
  for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    and (intro_speaker_id is null or private.can_use_character(intro_speaker_id))
  );
drop policy if exists stories_update on public.stories;
create policy stories_update on public.stories
  for update to authenticated
  using (owner_id = (select auth.uid()))
  with check (
    owner_id = (select auth.uid())
    and (intro_speaker_id is null or private.can_use_character(intro_speaker_id))
  );

-- ───────────── 3) 링크 공유로 작품 보기 ─────────────
-- 볼 수 있는 경우: 내 작품, 링크 공유(unlisted), 공개·승인. 그 밖에는 null.
-- 돌려주는 것은 "작품 보기" 화면에 필요한 표시용 칸뿐이다. 프롬프트용 칸(세계관·시작 상황·캐릭터별 관계)과
-- 캐릭터 상세(성격·예시 대화 등)는 넣지 않는다 — 만든 사람의 설정을 링크만으로 다 볼 수 없게.
-- 인트로는 대화를 시작하면 첫 메시지로 보이는 내용이라 넣는다(줄 단위 형식 그대로).
create or replace function public.shared_story(p_story_id uuid)
returns jsonb language sql stable security definer set search_path = ''
as $$
  select jsonb_build_object(
    'id', s.id,
    'title', s.title,
    'description', s.description,
    'intro', s.intro,
    'tags', coalesce(to_jsonb(s.tags), '[]'::jsonb),
    'visibility', s.visibility,
    'is_owner', s.owner_id = (select auth.uid()),
    'owner_nickname', p.nickname,
    'characters', coalesce((
      select jsonb_agg(
        jsonb_build_object(
          'id', c.id, 'name', c.name, 'tagline', c.tagline, 'avatar_url', c.avatar_url
        ) order by sc.position, c.name
      )
      from public.story_characters sc
      join public.characters c on c.id = sc.character_id
      where sc.story_id = s.id
    ), '[]'::jsonb)
  )
  from public.stories s
  join public.profiles p on p.id = s.owner_id
  where s.id = p_story_id
    and (select auth.uid()) is not null
    and (
      s.owner_id = (select auth.uid())
      or s.visibility = 'unlisted'
      or (s.visibility = 'public' and s.review_status = 'approved')
    );
$$;
revoke all on function public.shared_story(uuid) from public, anon;
grant execute on function public.shared_story(uuid) to authenticated;
