-- M1-4 (#31) 대화 시작 — 채팅방·등장 캐릭터·인트로 메시지를 한 번에 만든다
--
-- public.start_room(작품 id, 페르소나 id) → 새 채팅방 id
--  1) rooms: 주인 = 부른 사용자, 제목 = 작품 제목, 페르소나 = 넘긴 값(비면 rooms_persona 트리거가 기본 페르소나)
--  2) room_participants: 작품의 등장 캐릭터(story_characters, position 순)와 수다 정도
--  3) messages: 인트로를 줄마다 메시지 하나로. 줄 머리표 {{narrator}} → narrator, {{user}} → user,
--     {{char}} → character(첫 등장 캐릭터). seq는 1부터, 끝나면 rooms.next_seq를 그다음으로.
--     파싱 규칙은 src/lib/characters/example-dialogue.ts(parseExampleDialogue)와 같다:
--     머리표 없는 줄은 앞 줄에 이어 붙이고, 첫 줄부터 머리표가 없으면 캐릭터 대사로 본다.
--
-- security invoker: 부른 사용자 권한으로 실행되므로 RLS가 그대로 적용된다.
--  - 읽을 수 없는 작품(남의 비공개·링크 공유)은 select에서 보이지 않아 "작품을 찾을 수 없음"
--  - rooms_insert 정책(can_read_story), rooms_persona 트리거(남의 페르소나 거부)도 그대로 걸린다
-- 한 함수 호출 = 한 트랜잭션이라, 중간에 실패하면 방도 메시지도 남지 않는다.
-- 원작 기억(canon_*) 복사는 원작 기억 편집 기능(M2)을 만들 때 여기에 더한다.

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

  update public.rooms set next_seq = v_seq + 1 where id = v_room;
  return v_room;
end;
$$;

revoke all on function public.start_room(uuid, uuid) from public, anon;
grant execute on function public.start_room(uuid, uuid) to authenticated;
