-- M1-8 (#43) 메시지 삭제 — 검수에서 추가(말풍선 아래 도구 줄: 다시 생성·수정·삭제)
--
-- public.delete_message(채팅방, 메시지) → 지운 seq
--  - 화면에 보이는 메시지(선택된 변형, 지우지 않은 것) 하나를 지운다. 그 seq의 재생성 후보도 함께 지운다
--    (후보만 남으면 넘겨 볼 수 없는 답이 DB에 쌓인다).
--  - 실제로 지우지 않고 deleted_at = now()(되감기 M1-9와 같은 소프트 삭제). 화면·프롬프트는 활성 경로만 읽는다.
--  - 사용자·캐릭터·내레이션(system 제외). 인트로 메시지도 이 방 안에서만 지워진다.
-- 지운 seq를 근거로 한 기억의 처리(명세 §6.5)는 기억 기능(M2)에서 더한다.
--
-- security invoker: 부른 사용자 권한(RLS)으로 실행된다. 방 행을 update로 잠가 재생성·고르기·수정과 겹치지 않게 한다.
-- 오류 코드: P0002 방·메시지 없음 / 22023 지울 수 없는 메시지

create or replace function public.delete_message(p_room_id uuid, p_message_id uuid)
returns bigint
language plpgsql
security invoker
set search_path = ''
as $$
declare
  v_uid uuid := (select auth.uid());
  v_msg public.messages%rowtype;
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

  update public.messages set deleted_at = now()
   where room_id = p_room_id and seq = v_msg.seq and deleted_at is null;

  return v_msg.seq;
end;
$$;

revoke all on function public.delete_message(uuid, uuid) from public, anon;
grant execute on function public.delete_message(uuid, uuid) to authenticated;
