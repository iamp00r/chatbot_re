-- M1-17 (#63) 다시 생성 탐색 축 넓히기
--
-- 1) messages.style — 그 답을 만들 때 준 탐색 축 값(코드 `src/lib/chat/explore.ts`)
--    {axis: null|'length'|'pace'|'dialogue'|'temperature', pace: -1~1, dialogue: -1~1, temperature: 0.7~1.3}
--    다시 생성한 후보는 축 하나만 기본값과 다르다. 선호를 끈 사용자·옛 답은 null
-- 2) begin_turn — pick 기록에 고른 답과 후보별 style을 함께 남긴다(그 밖은 20261202000001과 같다)
--    detail = {variant, chars, target, style, candidates: [{variant, chars, target, style}]}

-- ───────────── 1) 답의 탐색 값 ─────────────
alter table public.messages add column if not exists style jsonb;
alter table public.messages drop constraint if exists messages_style_object;
alter table public.messages add constraint messages_style_object
  check (style is null or (jsonb_typeof(style) = 'object' and pg_column_size(style) <= 1024));

-- ───────────── 2) 턴 시작: 고른 답 기록에 후보별 style ─────────────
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
             'variant', m.variant, 'chars', char_length(m.content), 'target', m.target_chars,
             'style', m.style)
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
                                 'target', v_last.target_chars, 'style', v_last.style,
                                 'candidates', v_cands));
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
