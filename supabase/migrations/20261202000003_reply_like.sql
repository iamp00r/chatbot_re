-- M1-18 (#65) 답 좋아요
--
-- 1) feedback_events.kind에 'like' — 캐릭터 답에 누른 좋아요. 답 하나에 하나(다시 누르면 지운다)
--    detail = {variant, chars, target, style, candidates: [{variant, chars, target, style}]}
--    (pick과 같은 모양 — 좋아요한 답과 그 자리의 후보들. 선호 계산은 `src/lib/chat/preferences.ts`)
-- 2) public.toggle_like(방, 메시지) — 누르면 기록, 이미 있으면 지운다. {liked}를 돌려준다
--    security invoker(부른 사용자 권한 + RLS). 모델이 만든 캐릭터 답(인트로 제외)·지우지 않은 답만

-- ───────────── 1) 종류에 like ─────────────
alter table public.feedback_events drop constraint if exists feedback_events_kind_check;
alter table public.feedback_events add constraint feedback_events_kind_check
  check (kind in ('pick','edit','delete','rewind','ooc','like'));

create unique index if not exists feedback_events_one_like
  on public.feedback_events(message_id) where kind = 'like';

-- ───────────── 2) 좋아요 누르기·취소 ─────────────
create or replace function public.toggle_like(p_room_id uuid, p_message_id uuid)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_intro bigint;
  v_msg public.messages%rowtype;
  v_cands jsonb;
begin
  if v_uid is null then
    raise exception '로그인이 필요합니다' using errcode = '42501';
  end if;

  -- 방 잠금 + 소유 확인(다른 메시지 함수들과 같은 순서)
  update public.rooms set next_seq = next_seq
   where id = p_room_id and owner_id = v_uid
  returning intro_last_seq into v_intro;
  if not found then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
  end if;

  select * into v_msg from public.messages m
   where m.id = p_message_id and m.room_id = p_room_id and m.deleted_at is null;
  if not found then
    raise exception '메시지를 찾을 수 없습니다' using errcode = 'P0002';
  end if;
  if v_msg.role <> 'character' or v_msg.seq <= v_intro then
    raise exception '캐릭터 답에만 좋아요를 누를 수 있습니다' using errcode = '22023';
  end if;

  delete from public.feedback_events f
   where f.message_id = p_message_id and f.kind = 'like';
  if found then
    return jsonb_build_object('liked', false);
  end if;

  select jsonb_agg(jsonb_build_object(
           'variant', m.variant, 'chars', char_length(m.content), 'target', m.target_chars,
           'style', m.style) order by m.variant)
    into v_cands
    from public.messages m
   where m.room_id = p_room_id and m.seq = v_msg.seq and m.deleted_at is null
     and m.role = 'character';

  insert into public.feedback_events (owner_id, room_id, message_id, seq, kind, role, detail)
  values (v_uid, p_room_id, v_msg.id, v_msg.seq, 'like', 'character',
          jsonb_build_object('variant', v_msg.variant, 'chars', char_length(v_msg.content),
                             'target', v_msg.target_chars, 'style', v_msg.style,
                             'candidates', v_cands));
  return jsonb_build_object('liked', true);
end;
$$;

revoke all on function public.toggle_like(uuid, uuid) from public, anon;
grant execute on function public.toggle_like(uuid, uuid) to authenticated;
