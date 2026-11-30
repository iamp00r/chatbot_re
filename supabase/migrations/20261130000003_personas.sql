-- M1-3 (#29) 페르소나 — 글자 수 제약, 사용자당 기본 1개, 채팅방의 기본 페르소나
--
-- 1) 칸 정리: is_default not null, created_at·updated_at(목록 정렬·폼 key), 글자 수 한도
--    (값은 src/lib/personas/fields.ts와 같다).
-- 2) 기본 페르소나는 사용자당 하나(부분 유니크 인덱스). 기본 바꾸기는 `update … set is_default = true` 한 번이면
--    트리거가 같은 사용자의 옛 기본을 먼저 내린다(한 문장 = 한 트랜잭션이라 중간에 기본이 둘이거나 없는 순간이 없다).
--    첫 페르소나는 자동으로 기본, 기본을 지우면 남은 것 중 가장 최근에 고친 것이 기본이 된다.
-- 3) 채팅방: 만들 때 persona_id를 비우면 그 사용자의 기본 페르소나가 들어간다(M1-3 인수 조건).
--    persona_id에는 방 주인의 페르소나만 넣을 수 있다(FK만으로는 남의 페르소나 id를 넣을 수 있었다).

-- ───────────── 1) 칸 정리 ─────────────
update public.personas set is_default = false where is_default is null;
alter table public.personas alter column is_default set not null;
alter table public.personas add column if not exists created_at timestamptz not null default now();
alter table public.personas add column if not exists updated_at timestamptz not null default now();

drop trigger if exists personas_set_updated_at on public.personas;
create trigger personas_set_updated_at before update on public.personas
  for each row execute function public.set_updated_at();

alter table public.personas drop constraint if exists personas_name_len;
alter table public.personas add constraint personas_name_len
  check (char_length(name) between 1 and 30);
alter table public.personas drop constraint if exists personas_description_len;
alter table public.personas add constraint personas_description_len
  check (char_length(description) <= 1000);

-- ───────────── 2) 사용자당 기본 1개 ─────────────
-- 이미 기본이 여럿인 사용자가 있으면 가장 먼저 만든(id가 작은) 것만 남긴다(인덱스를 만들 수 있게).
update public.personas p set is_default = false
  where p.is_default
    and exists (
      select 1 from public.personas q
      where q.owner_id = p.owner_id and q.is_default and q.id < p.id
    );
create unique index if not exists personas_one_default on public.personas(owner_id)
  where is_default;

-- 넣기·고치기 전에: 첫 페르소나는 기본으로, 새 기본이 생기면 옛 기본을 내린다.
-- security invoker: 사용자 JWT로 실행되면 RLS(personas_own) 안에서만 움직인다.
create or replace function public.personas_before_write()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and not new.is_default
     and not exists (select 1 from public.personas where owner_id = new.owner_id) then
    new.is_default := true;
  end if;

  if new.is_default and (tg_op = 'INSERT' or not old.is_default) then
    update public.personas set is_default = false
      where owner_id = new.owner_id and is_default and id <> new.id;
  end if;

  return new;
end;
$$;

drop trigger if exists personas_before_write on public.personas;
create trigger personas_before_write before insert or update of is_default on public.personas
  for each row execute function public.personas_before_write();

-- 지운 뒤에: 기본을 지웠으면 남은 것 중 가장 최근에 고친 것을 기본으로.
create or replace function public.personas_after_delete()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if old.is_default and not exists (
    select 1 from public.personas where owner_id = old.owner_id and is_default
  ) then
    update public.personas set is_default = true
      where id = (
        select id from public.personas
        where owner_id = old.owner_id
        order by updated_at desc, created_at desc, id
        limit 1
      );
  end if;
  return null;
end;
$$;

drop trigger if exists personas_after_delete on public.personas;
create trigger personas_after_delete after delete on public.personas
  for each row execute function public.personas_after_delete();

-- ───────────── 3) 채팅방의 페르소나 ─────────────
create or replace function public.rooms_persona()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if tg_op = 'INSERT' and new.persona_id is null then
    select id into new.persona_id from public.personas
      where owner_id = new.owner_id and is_default;
  elsif new.persona_id is not null and not exists (
    select 1 from public.personas where id = new.persona_id and owner_id = new.owner_id
  ) then
    raise exception '채팅방 주인의 페르소나가 아닙니다' using errcode = '42501';
  end if;
  return new;
end;
$$;

drop trigger if exists rooms_persona on public.rooms;
create trigger rooms_persona before insert or update of persona_id, owner_id on public.rooms
  for each row execute function public.rooms_persona();
