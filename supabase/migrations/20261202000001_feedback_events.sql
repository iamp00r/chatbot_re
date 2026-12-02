-- M1-16 (#61) 사용자 반응 추적과 선호 반영
--
-- 1) public.feedback_events — 사용자가 답에 보인 반응 기록(사용자 본인만 읽고 지운다)
--    kind
--    - pick    : 다시 생성 후보가 2개 이상인 답에서 하나를 고른 채 대화를 이어 감(begin_turn).
--                detail = {variant, chars, target, candidates: [{variant, chars, target}]}
--                같은 (방, seq)는 한 줄(되감기 뒤 다시 고르면 덮어씀)
--    - edit    : 메시지를 고침(edit_message). before_text = 고치기 전 원문, after_text = 고친 글
--    - delete  : 답 하나를 지움(delete_message). before_text = 지운 글
--    - rewind  : 되감기(rewind_room). seq = 되감은 자리, detail = {removed}
--    - ooc     : 보낸 메시지에 < > OOC 요청(begin_turn). after_text = < > 안의 글들
--    전에는 메시지를 고치면 원문이 덮어써져 남지 않았다(M1-8). 이제 원문이 이 표에 남는다.
--    기록은 각 DB 함수 안에서 같은 트랜잭션으로 한다(기록만 빠지거나 기록만 남는 일이 없게).
--    방을 지우면 그 방의 기록도 지운다(on delete cascade) — 선호도 그만큼 잊는다.
-- 2) messages.target_chars — 그 답을 만들 때 준 목표 길이(글자). 고른 답과 목표를 비교해 길이 선호를 옮긴다
-- 3) profiles.learn_preferences — 선호 반영 켜기/끄기("내 취향" 화면). 꺼도 기록은 계속한다
--
-- 함수는 모두 security invoker 그대로(부른 사용자 권한 + RLS). 오류 코드·반환 모양은 이전과 같다.

-- ───────────── 1) 반응 기록 ─────────────
create table if not exists public.feedback_events (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references public.profiles on delete cascade,
  room_id uuid not null references public.rooms on delete cascade,
  message_id uuid references public.messages on delete set null,
  seq bigint,
  kind text not null check (kind in ('pick','edit','delete','rewind','ooc')),
  role text check (role in ('user','character','narrator','system')),
  before_text text,
  after_text text,
  detail jsonb not null default '{}',
  created_at timestamptz not null default now()
);

create index if not exists feedback_events_owner_recent
  on public.feedback_events(owner_id, created_at desc);
create index if not exists feedback_events_room on public.feedback_events(room_id);
create unique index if not exists feedback_events_one_pick
  on public.feedback_events(room_id, seq) where kind = 'pick';

alter table public.feedback_events enable row level security;

-- Supabase는 새 테이블에 anon까지 전체 권한을 준다(M1-13 교훈) → 다시 정한다. 고치기(update)는 없음
revoke all on public.feedback_events from anon, authenticated;
grant select, insert, delete on public.feedback_events to authenticated;
grant all on public.feedback_events to service_role;

drop policy if exists feedback_events_select on public.feedback_events;
create policy feedback_events_select on public.feedback_events
  for select to authenticated
  using (owner_id = (select auth.uid()));

-- 넣기는 DB 함수(security invoker)가 한다. 내 방에 내 이름으로만
drop policy if exists feedback_events_insert on public.feedback_events;
create policy feedback_events_insert on public.feedback_events
  for insert to authenticated
  with check (owner_id = (select auth.uid()) and private.owns_room(room_id));

-- "기록 지우기"
drop policy if exists feedback_events_delete on public.feedback_events;
create policy feedback_events_delete on public.feedback_events
  for delete to authenticated
  using (owner_id = (select auth.uid()));

-- ───────────── 2) 답의 목표 길이 ─────────────
alter table public.messages add column if not exists target_chars int;
alter table public.messages drop constraint if exists messages_target_chars_range;
alter table public.messages add constraint messages_target_chars_range
  check (target_chars is null or target_chars between 50 and 4000);

-- ───────────── 3) 선호 반영 켜기/끄기 ─────────────
alter table public.profiles add column if not exists learn_preferences boolean not null default true;

-- ───────────── 4) 턴 시작: 고른 답·OOC 기록 ─────────────
-- 20261130000005_begin_turn.sql에 두 가지를 더한다.
--  - 마지막 활성 메시지가 모델이 만든 캐릭터 답이고 살아 있는 후보가 2개 이상이면 pick 기록
--  - 보낸 메시지에 <…>가 있으면 ooc 기록
create or replace function public.begin_turn(p_room_id uuid, p_content text default null)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_content text := nullif(btrim(p_content, E' \t\r\n'), '');
  v_next bigint;
  v_intro bigint;
  v_user_seq bigint;
  v_reply_seq bigint;
  v_msg uuid;
  v_present uuid[];
  v_last public.messages%rowtype;
  v_cands jsonb;
  v_ncands int;
  v_ooc text;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;
  if p_content is not null and v_content is null then
    raise exception '메시지가 비어 있습니다' using errcode = '22023';
  end if;
  if char_length(v_content) > 2000 then
    raise exception '메시지는 2,000자까지입니다' using errcode = '22001';
  end if;

  update public.rooms
     set next_seq = next_seq + case when v_content is null then 1 else 2 end
   where id = p_room_id and owner_id = v_uid
  returning next_seq, intro_last_seq into v_next, v_intro;
  if v_next is null then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  -- 고른 답: 대화를 이어 가는 순간 마지막 답의 선택이 굳는다
  select * into v_last from public.messages m
   where m.room_id = p_room_id and m.is_selected and m.deleted_at is null
   order by m.seq desc limit 1;
  if found and v_last.role = 'character' and v_last.seq > v_intro then
    select jsonb_agg(jsonb_build_object(
             'variant', m.variant, 'chars', char_length(m.content), 'target', m.target_chars)
             order by m.variant),
           count(*)
      into v_cands, v_ncands
      from public.messages m
     where m.room_id = p_room_id and m.seq = v_last.seq and m.deleted_at is null
       and m.role = 'character';
    if v_ncands >= 2 then
      -- 되감은 뒤 다시 고르면 같은 자리의 옛 기록을 바꾼다(기록은 고치기 권한이 없어 지우고 넣는다)
      delete from public.feedback_events f
       where f.room_id = p_room_id and f.seq = v_last.seq and f.kind = 'pick';
      insert into public.feedback_events (owner_id, room_id, message_id, seq, kind, role, detail)
      values (v_uid, p_room_id, v_last.id, v_last.seq, 'pick', 'character',
              jsonb_build_object('variant', v_last.variant, 'chars', char_length(v_last.content),
                                 'target', v_last.target_chars, 'candidates', v_cands));
    end if;
  end if;

  v_reply_seq := v_next - 1;

  if v_content is not null then
    v_user_seq := v_next - 2;
    select coalesce(array_agg(rp.character_id order by rp.character_id), '{}')
      into v_present
      from public.room_participants rp
     where rp.room_id = p_room_id and rp.in_scene;
    insert into public.messages (room_id, seq, role, content, present_character_ids)
      values (p_room_id, v_user_seq, 'user', v_content, v_present)
      returning id into v_msg;

    -- OOC 요청: < > 안의 글(여러 개면 줄로 잇는다)
    select string_agg(btrim(m[1]), E'\n') into v_ooc
      from regexp_matches(v_content, '<([^<>]+)>', 'g') as m
     where btrim(m[1]) <> '';
    if v_ooc is not null then
      insert into public.feedback_events (owner_id, room_id, message_id, seq, kind, role, after_text)
      values (v_uid, p_room_id, v_msg, v_user_seq, 'ooc', 'user', v_ooc);
    end if;
  end if;

  return jsonb_build_object('userMessageId', v_msg, 'userSeq', v_user_seq, 'replySeq', v_reply_seq);
end;
$$;

revoke all on function public.begin_turn(uuid, text) from public, anon;
grant execute on function public.begin_turn(uuid, text) to authenticated;

-- ───────────── 5) 메시지 수정: 원문 보존 ─────────────
-- 20261201000002_edit_message.sql과 같고, 내용이 바뀌면 edit 기록(원문·고친 글)을 남긴다
create or replace function public.edit_message(p_room_id uuid, p_message_id uuid, p_content text)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_content text := btrim(coalesce(p_content, ''), E' \t\r\n');
  v_msg public.messages%rowtype;
  v_before text;
  v_limit int;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  update public.rooms set next_seq = next_seq
   where id = p_room_id and owner_id = v_uid;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select * into v_msg from public.messages m
   where m.id = p_message_id and m.room_id = p_room_id
     and m.is_selected and m.deleted_at is null;
  if not found then
    raise exception '메시지를 찾을 수 없습니다' using errcode = 'P0002';
  end if;
  if v_msg.role = 'system' then
    raise exception '이 메시지는 고칠 수 없습니다' using errcode = '22023';
  end if;

  v_content := replace(replace(v_content, E'\r\n', E'\n'), E'\r', E'\n');
  if v_content = '' then
    raise exception '내용을 입력하세요' using errcode = '22023';
  end if;
  v_limit := case when v_msg.role = 'user' then 2000 else 4000 end;
  if char_length(v_content) > v_limit then
    raise exception '% 자까지 쓸 수 있습니다', v_limit using errcode = '22001';
  end if;

  if v_content is distinct from v_msg.content then
    v_before := v_msg.content;
    update public.messages set content = v_content, edited_at = now()
     where id = v_msg.id
    returning * into v_msg;
    insert into public.feedback_events
      (owner_id, room_id, message_id, seq, kind, role, before_text, after_text, detail)
    values (v_uid, p_room_id, v_msg.id, v_msg.seq, 'edit', v_msg.role, v_before, v_msg.content,
            jsonb_build_object('variant', v_msg.variant, 'target', v_msg.target_chars));
  end if;

  return jsonb_build_object('id', v_msg.id, 'content', v_msg.content, 'editedAt', v_msg.edited_at);
end;
$$;

revoke all on function public.edit_message(uuid, uuid, text) from public, anon;
grant execute on function public.edit_message(uuid, uuid, text) to authenticated;

-- ───────────── 6) 답 하나 삭제: 지운 답 기록 ─────────────
-- 20261201000004_delete_one_variant.sql과 같고, delete 기록을 남긴다
create or replace function public.delete_message(p_room_id uuid, p_message_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_msg public.messages%rowtype;
  v_next public.messages%rowtype;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  update public.rooms set next_seq = next_seq
   where id = p_room_id and owner_id = v_uid;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select * into v_msg from public.messages m
   where m.id = p_message_id and m.room_id = p_room_id
     and m.is_selected and m.deleted_at is null;
  if not found then
    raise exception '메시지를 찾을 수 없습니다' using errcode = 'P0002';
  end if;
  if v_msg.role = 'system' then
    raise exception '이 메시지는 지울 수 없습니다' using errcode = '22023';
  end if;

  update public.messages set deleted_at = now(), is_selected = false where id = v_msg.id;
  insert into public.feedback_events
    (owner_id, room_id, message_id, seq, kind, role, before_text, detail)
  values (v_uid, p_room_id, v_msg.id, v_msg.seq, 'delete', v_msg.role, v_msg.content,
          jsonb_build_object('variant', v_msg.variant, 'chars', char_length(v_msg.content),
                             'target', v_msg.target_chars));

  -- 남은 후보 중 지운 것 바로 앞 번호, 없으면 바로 뒤 번호
  select * into v_next from public.messages m
   where m.room_id = p_room_id and m.seq = v_msg.seq and m.deleted_at is null
   order by (m.variant > v_msg.variant), abs(m.variant - v_msg.variant)
   limit 1;
  if found then
    update public.messages set is_selected = true where id = v_next.id;
    return jsonb_build_object(
      'seq', v_msg.seq,
      'selected', jsonb_build_object('id', v_next.id, 'variant', v_next.variant, 'content', v_next.content)
    );
  end if;

  return jsonb_build_object('seq', v_msg.seq, 'selected', null);
end;
$$;

revoke all on function public.delete_message(uuid, uuid) from public, anon;
grant execute on function public.delete_message(uuid, uuid) to authenticated;

-- ───────────── 7) 되감기: 되감기 기록 ─────────────
-- 20261201000005_rewind_room.sql과 같고, 지운 메시지가 있으면 rewind 기록을 남긴다
create or replace function public.rewind_room(p_room_id uuid, p_seq bigint)
returns integer
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_count integer;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  update public.rooms
     set extracted_upto_seq = least(coalesce(extracted_upto_seq, 0), p_seq),
         summary_upto_seq = least(coalesce(summary_upto_seq, 0), p_seq)
   where id = p_room_id and owner_id = v_uid;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  if not exists (
    select 1 from public.messages m
     where m.room_id = p_room_id and m.seq = p_seq and m.is_selected and m.deleted_at is null
  ) then
    raise exception '메시지를 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  update public.messages set deleted_at = now()
   where room_id = p_room_id and seq > p_seq and deleted_at is null;
  get diagnostics v_count = row_count;

  if v_count > 0 then
    insert into public.feedback_events (owner_id, room_id, seq, kind, detail)
    values (v_uid, p_room_id, p_seq, 'rewind', jsonb_build_object('removed', v_count));
  end if;
  return v_count;
end;
$$;

revoke all on function public.rewind_room(uuid, bigint) from public, anon;
grant execute on function public.rewind_room(uuid, bigint) to authenticated;
