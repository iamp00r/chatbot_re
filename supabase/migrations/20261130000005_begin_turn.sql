-- M1-5 (#35) 스트리밍 답변 — 턴 시작: 사용자 메시지 저장 + 답장 자리(seq) 예약
--
-- public.begin_turn(채팅방 id, 사용자 메시지) → {"userMessageId", "userSeq", "replySeq"}
--  1) rooms.next_seq를 한 번에 올린다(사용자 메시지가 있으면 +2, 없으면 +1).
--     update가 방 행을 잠그므로, 같은 방에 요청이 겹쳐도 seq가 겹치지 않는다.
--  2) 사용자 메시지가 있으면 messages에 저장(role=user, 장면 참여자 = 지금 장면에 있는 캐릭터).
--  3) 답장 seq는 예약만 한다. 답장은 생성이 끝나거나 중단될 때 서버가 그 seq로 저장한다.
--     생성이 실패해 답장이 저장되지 않으면 그 seq는 비어 있게 된다(순서만 쓰므로 문제없음).
-- p_content가 null이면(이어 말하기, M3) 사용자 메시지 없이 답장 seq만 예약한다.
--
-- security invoker: 부른 사용자 권한(RLS)으로 실행된다. 남의 방은 update에서 보이지 않아 "채팅방을 찾을 수 없음".
-- 길이 한도(2,000자)는 서버 코드(Zod)와 여기서 함께 지킨다.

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
  v_user_seq bigint;
  v_reply_seq bigint;
  v_msg uuid;
  v_present uuid[];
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
  returning next_seq into v_next;
  if v_next is null then
    raise exception '채팅방을 찾을 수 없습니다' using errcode = 'P0002';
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
  end if;

  return jsonb_build_object('userMessageId', v_msg, 'userSeq', v_user_seq, 'replySeq', v_reply_seq);
end;
$$;

revoke all on function public.begin_turn(uuid, text) from public, anon;
grant execute on function public.begin_turn(uuid, text) to authenticated;
