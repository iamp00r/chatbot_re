-- M1-7 (#41) 재생성·스와이프
--
-- 1) rooms.intro_last_seq: 인트로 메시지의 마지막 seq(인트로가 없으면 0). start_room이 채운다.
--    인트로는 작품 주인이 쓴 글이라 "다시 생성"하지 않는다(재생성은 모델이 만든 답만).
--    이미 있던 방은 한 번 채운다: start_room은 방과 인트로를 한 트랜잭션에서 넣으므로
--    인트로 메시지의 created_at = 방의 created_at(now()는 트랜잭션 시작 시각)이다.
-- 2) begin_regenerate(방): 마지막 활성 메시지가 모델이 만든 캐릭터 답이고 변형이 10개 미만이면
--    {seq, variant(다음 번호), characterId}를 돌려준다. 새 변형은 생성이 끝나거나 중단될 때 서버가
--    is_selected=false로 넣고 select_variant로 선택을 옮긴다.
-- 3) select_variant(방, seq, variant): 마지막 seq에서만. 같은 seq의 선택을 한 트랜잭션으로 옮긴다
--    (활성 경로에서 seq당 선택은 하나 — messages_one_selected_per_seq 부분 유니크 인덱스).
--
-- 모두 security invoker: 부른 사용자 권한(RLS)으로 실행된다. 남의 방은 update에서 보이지 않아 P0002.
-- 방 행을 update로 잠가 같은 방의 재생성·선택·턴 시작이 겹치지 않게 한다.
-- 오류 코드: P0002 방·변형 없음 / 22023 마지막 캐릭터 답이 아님(인트로 포함) / 54000 변형 10개 한도
-- 재생성한 seq가 기억 추출에 반영됐을 때의 무효화(명세 §6.5)는 기억 기능(M2-8)에서 더한다.

-- ───────────── 1) 인트로 경계 ─────────────
alter table public.rooms add column if not exists intro_last_seq bigint not null default 0;

update public.rooms r
   set intro_last_seq = coalesce(
         (select max(m.seq) from public.messages m
           where m.room_id = r.id and m.created_at = r.created_at), 0)
 where r.intro_last_seq = 0;

-- start_room: 인트로 경계를 함께 기록한다(나머지는 20261130000004_start_room.sql과 같다)
create or replace function public.start_room(p_story_id uuid, p_persona_id uuid default null)
returns uuid
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_title text;
  v_intro text;
  v_room uuid;
  v_chars uuid[];
  v_roles text[] := '{}';
  v_texts text[] := '{}';
  v_row text;
  v_m text[];
  v_n int;
  v_text text;
  v_seq bigint := 0;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  select s.title, s.intro into v_title, v_intro
    from public.stories s where s.id = p_story_id;
  if not found then
    raise exception '작품을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select coalesce(array_agg(sc.character_id order by sc.position, sc.character_id), '{}')
    into v_chars
    from public.story_characters sc where sc.story_id = p_story_id;

  insert into public.rooms (owner_id, story_id, persona_id, title)
    values (v_uid, p_story_id, p_persona_id, v_title)
    returning id into v_room;

  insert into public.room_participants (room_id, character_id, talkativeness)
    select v_room, sc.character_id, sc.talkativeness
    from public.story_characters sc where sc.story_id = p_story_id;

  -- 인트로 파싱
  foreach v_row in array string_to_array(replace(replace(coalesce(v_intro, ''), E'\r\n', E'\n'), E'\r', E'\n'), E'\n') loop
    v_m := regexp_match(v_row, '^\{\{(user|char|narrator)\}\}:[ \t]?(.*)$');
    v_n := cardinality(v_texts);
    if v_m is not null then
      v_roles := v_roles || v_m[1];
      v_texts := v_texts || v_m[2];
    elsif v_n > 0 then
      v_texts[v_n] := v_texts[v_n] || E'\n' || v_row;
    elsif btrim(v_row) <> '' then
      v_roles := v_roles || 'char'::text;
      v_texts := v_texts || v_row;
    end if;
  end loop;

  for i in 1 .. cardinality(v_texts) loop
    v_text := btrim(v_texts[i], E' \t\n');
    continue when v_text = '';
    v_seq := v_seq + 1;
    insert into public.messages (room_id, seq, role, character_id, content, present_character_ids)
      values (
        v_room,
        v_seq,
        case v_roles[i] when 'char' then 'character' else v_roles[i] end,
        case when v_roles[i] = 'char' then v_chars[1] end,
        v_text,
        v_chars
      );
  end loop;

  update public.rooms set next_seq = v_seq + 1, intro_last_seq = v_seq where id = v_room;
  return v_room;
end;
$$;

revoke all on function public.start_room(uuid, uuid) from public, anon;
grant execute on function public.start_room(uuid, uuid) to authenticated;

-- ───────────── 2) 재생성 시작 ─────────────
create or replace function public.begin_regenerate(p_room_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_intro bigint;
  v_last public.messages%rowtype;
  v_count int;
  v_max int;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  update public.rooms set next_seq = next_seq
   where id = p_room_id and owner_id = v_uid
  returning intro_last_seq into v_intro;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select * into v_last from public.messages m
   where m.room_id = p_room_id and m.is_selected and m.deleted_at is null
   order by m.seq desc limit 1;
  if not found or v_last.role <> 'character' or v_last.seq <= v_intro then
    raise exception '마지막 캐릭터 답만 다시 만들 수 있습니다' using errcode = '22023';
  end if;

  select count(*), max(m.variant) into v_count, v_max from public.messages m
   where m.room_id = p_room_id and m.seq = v_last.seq and m.deleted_at is null;
  if v_count >= 10 then
    raise exception '답은 10개까지 만들 수 있습니다' using errcode = '54000';
  end if;

  return jsonb_build_object(
    'seq', v_last.seq,
    'variant', v_max + 1,
    'characterId', v_last.character_id
  );
end;
$$;

revoke all on function public.begin_regenerate(uuid) from public, anon;
grant execute on function public.begin_regenerate(uuid) to authenticated;

-- ───────────── 3) 변형 고르기 ─────────────
create or replace function public.select_variant(p_room_id uuid, p_seq bigint, p_variant int)
returns void
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_intro bigint;
  v_last_seq bigint;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  update public.rooms set next_seq = next_seq
   where id = p_room_id and owner_id = v_uid
  returning intro_last_seq into v_intro;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select max(m.seq) into v_last_seq from public.messages m
   where m.room_id = p_room_id and m.is_selected and m.deleted_at is null;
  if v_last_seq is distinct from p_seq or p_seq <= v_intro then
    raise exception '마지막 캐릭터 답에서만 고를 수 있습니다' using errcode = '22023';
  end if;

  if not exists (
    select 1 from public.messages m
     where m.room_id = p_room_id and m.seq = p_seq and m.variant = p_variant
       and m.deleted_at is null and m.role = 'character'
  ) then
    raise exception '그 답을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  -- 먼저 내리고 올린다(부분 유니크 인덱스: 활성 경로의 seq당 선택 하나)
  update public.messages set is_selected = false
   where room_id = p_room_id and seq = p_seq and is_selected and variant <> p_variant;
  update public.messages set is_selected = true
   where room_id = p_room_id and seq = p_seq and variant = p_variant and not is_selected;
end;
$$;

revoke all on function public.select_variant(uuid, bigint, int) from public, anon;
grant execute on function public.select_variant(uuid, bigint, int) to authenticated;
