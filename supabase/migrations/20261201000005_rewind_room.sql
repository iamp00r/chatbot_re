-- M1-9 (#45) 되감기 — "여기로 되감기"를 누른 메시지 뒤의 대화를 지운다
--
-- public.rewind_room(채팅방, seq) → 지운 메시지 수(재생성 후보 포함)
--  - p_seq는 지금 대화(활성 경로)에 보이는 메시지의 seq여야 한다.
--  - seq > p_seq 인 메시지를 모두 소프트 삭제(deleted_at = now()). 재생성 후보도 함께.
--    M1-8 삭제와 같은 칸이라 화면·프롬프트는 활성 경로만 읽는다.
--  - 기억 추출·요약 위치를 p_seq 이하로 돌린다(명세 §6.5 5단계). 지금은 추출·요약이 없어 늘 0이지만,
--    M2에서 이 위치 뒤의 메시지를 다시 처리하게 된다. 기억의 무효화(§6.5 2~4·6단계)는 M2-8에서 더한다.
--  - rooms.next_seq는 그대로: 새 메시지는 지운 seq 뒤 번호를 받는다(지운 행도 유니크 인덱스에 남아 있다).
--
-- security invoker: 부른 사용자 권한(RLS)으로 실행된다. 방 행을 update로 잠가 생성·재생성·수정과 겹치지 않게 한다.
-- 오류 코드: P0002 방·메시지 없음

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
  return v_count;
end;
$$;

revoke all on function public.rewind_room(uuid, bigint) from public, anon;
grant execute on function public.rewind_room(uuid, bigint) to authenticated;
