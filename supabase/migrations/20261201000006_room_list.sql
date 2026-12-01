-- M1-11 (#51) 채팅방 목록·이름 변경·삭제
--
-- 1) rooms.last_message_at — 목록을 "최근 대화 순"으로 정렬하는 칸.
--    updated_at은 이름을 바꿔도 바뀌므로 쓰지 않는다. 메시지가 새로 생길 때(보내기·답장·다시 생성·인트로)만
--    트리거가 now()로 올린다. 수정·삭제·되감기는 "대화"가 아니라서 바꾸지 않는다.
-- 2) rooms.title 길이 1~50자(작품 제목과 같다). null이면 화면은 작품 제목을 쓴다(이름을 비우면 null).
-- 3) 방을 지워도 generation_logs는 남긴다.
--    전에는 room_id·message_id FK가 on delete cascade라 방을 지우면 그 방의 로그가 같이 사라졌고,
--    일일 토큰 한도·분당 횟수(오늘의 generation_logs 합계)가 그만큼 줄어드는 구멍이 있었다.
--    - owner_id 칸 추가(누가 쓴 사용량인지). 방이 없어져도 본인 사용량으로 읽힌다.
--    - room_id·message_id FK를 on delete set null로.
--    - 지운 방의 로그는 프롬프트 본문을 비운다(지운 대화가 로그에 남지 않게). 토큰·시간·모델은 남는다.
--    - 읽기 정책: 내 방 로그 또는 owner_id가 나인 로그.

-- ───────────── 1) 최근 대화 시각 ─────────────
alter table public.rooms add column if not exists last_message_at timestamptz;

update public.rooms r
   set last_message_at = coalesce(
     (select max(m.created_at) from public.messages m where m.room_id = r.id),
     r.created_at,
     now())
 where r.last_message_at is null;

alter table public.rooms alter column last_message_at set default now();
alter table public.rooms alter column last_message_at set not null;

create index if not exists rooms_owner_recent on public.rooms(owner_id, last_message_at desc);

-- 메시지가 생기면 방의 최근 대화 시각을 올린다.
-- security definer: 답장 저장 경로가 어떤 권한으로 메시지를 넣든 방 행 하나(new.room_id)만 건드린다.
create or replace function private.touch_room_last_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.rooms set last_message_at = now()
   where id = new.room_id and last_message_at < now();
  return null;
end;
$$;

revoke all on function private.touch_room_last_message() from public, anon, authenticated;

drop trigger if exists messages_touch_room on public.messages;
create trigger messages_touch_room after insert on public.messages
  for each row execute function private.touch_room_last_message();

-- ───────────── 2) 방 이름 길이 ─────────────
alter table public.rooms drop constraint if exists rooms_title_len;
alter table public.rooms add constraint rooms_title_len
  check (title is null or char_length(title) between 1 and 50);

-- ───────────── 3) 방을 지워도 사용량 기록은 남긴다 ─────────────
alter table public.generation_logs
  add column if not exists owner_id uuid references public.profiles on delete cascade;

update public.generation_logs g
   set owner_id = r.owner_id
  from public.rooms r
 where g.room_id = r.id and g.owner_id is null;

create index if not exists generation_logs_owner on public.generation_logs(owner_id, created_at);

alter table public.generation_logs drop constraint if exists generation_logs_room_id_fkey;
alter table public.generation_logs add constraint generation_logs_room_id_fkey
  foreign key (room_id) references public.rooms on delete set null;
alter table public.generation_logs drop constraint if exists generation_logs_message_id_fkey;
alter table public.generation_logs add constraint generation_logs_message_id_fkey
  foreign key (message_id) references public.messages on delete set null;

-- 방을 지우기 직전에 그 방 로그의 프롬프트 본문을 비운다(FK의 set null보다 먼저 돈다).
-- 사용자는 generation_logs를 고칠 수 없으므로 security definer. 지워지는 방(old.id)의 로그만 건드린다.
create or replace function private.scrub_room_logs()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.generation_logs
     set prompt = '{"deleted":true}'::jsonb,
         owner_id = coalesce(owner_id, old.owner_id)
   where room_id = old.id;
  return old;
end;
$$;

revoke all on function private.scrub_room_logs() from public, anon, authenticated;

drop trigger if exists rooms_scrub_logs on public.rooms;
create trigger rooms_scrub_logs before delete on public.rooms
  for each row execute function private.scrub_room_logs();

drop policy if exists generation_logs_read_own_room on public.generation_logs;
drop policy if exists generation_logs_read_own on public.generation_logs;
create policy generation_logs_read_own on public.generation_logs
  for select to authenticated
  using (
    owner_id = (select auth.uid())
    or (room_id is not null and private.owns_room(room_id))
  );

-- ───────────── 4) 내 채팅방 목록 ─────────────
-- public.list_my_rooms(최대 개수) → 최근 대화 순. 화면에 필요한 것을 한 번에 읽는다:
-- 방 이름(없으면 null → 화면이 작품 제목), 작품 제목, 페르소나 이름, 첫 등장 캐릭터(작품의 순서),
-- 지금 대화(활성 경로)의 마지막 메시지 앞부분 120자.
-- security invoker: 부른 사용자 권한(RLS)으로 읽는다. 내 방만 보인다.
create or replace function public.list_my_rooms(p_limit integer default 100)
returns table (
  id uuid,
  title text,
  story_id uuid,
  story_title text,
  persona_name text,
  character_name text,
  character_avatar_url text,
  last_message_at timestamptz,
  last_role text,
  last_content text
)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.id, r.title, r.story_id, s.title, p.name, c.name, c.avatar_url,
         r.last_message_at, lm.role, left(lm.content, 120)
    from public.rooms r
    left join public.stories s on s.id = r.story_id
    left join public.personas p on p.id = r.persona_id
    left join lateral (
      select ch.name, ch.avatar_url
        from public.room_participants rp
        join public.characters ch on ch.id = rp.character_id
        left join public.story_characters sc
          on sc.story_id = r.story_id and sc.character_id = rp.character_id
       where rp.room_id = r.id
       order by sc.position nulls last, ch.name
       limit 1
    ) c on true
    left join lateral (
      select m.role, m.content
        from public.messages m
       where m.room_id = r.id and m.is_selected and m.deleted_at is null
       order by m.seq desc
       limit 1
    ) lm on true
   where r.owner_id = (select auth.uid())
   order by r.last_message_at desc, r.id
   limit least(greatest(coalesce(p_limit, 100), 1), 200);
$$;

revoke all on function public.list_my_rooms(integer) from public, anon;
grant execute on function public.list_my_rooms(integer) to authenticated;
