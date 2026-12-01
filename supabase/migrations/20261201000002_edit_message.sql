-- M1-8 (#43) 메시지 수정
--
-- public.edit_message(채팅방, 메시지, 새 내용) → {"id", "content", "editedAt"}
--  - 활성 메시지만: 선택된 변형이고 되감기로 지우지 않은 것(is_selected and deleted_at is null).
--    고르지 않은 재생성 후보는 넘겨서 고른 뒤 고친다.
--  - 사용자·캐릭터·내레이션 메시지(system 제외). 인트로 메시지도 이 방 안에서만 고쳐진다(작품의 인트로는 그대로).
--  - 앞뒤 공백을 정리하고, 비면 거부. 글자 수: 내 메시지 2,000자(보낼 때와 같음), 캐릭터·내레이션 4,000자.
--  - 내용이 같으면 아무것도 바꾸지 않는다(edited_at도 그대로).
--  - 바뀌면 edited_at = now() → 화면의 "수정됨".
-- 고친 seq를 근거로 한 기억의 무효화·재추출(명세 §5.1)은 기억 기능(M2)에서 더한다.
--
-- security invoker: 부른 사용자 권한(RLS)으로 실행된다. 방 행을 update로 잠가 같은 방의 재생성·고르기와 겹치지 않게 한다.
-- 오류 코드: P0002 방·메시지 없음 / 22023 빈 내용·고칠 수 없는 메시지 / 22001 너무 긺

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
    update public.messages set content = v_content, edited_at = now()
     where id = v_msg.id
    returning * into v_msg;
  end if;

  return jsonb_build_object('id', v_msg.id, 'content', v_msg.content, 'editedAt', v_msg.edited_at);
end;
$$;

revoke all on function public.edit_message(uuid, uuid, text) from public, anon;
grant execute on function public.edit_message(uuid, uuid, text) to authenticated;
