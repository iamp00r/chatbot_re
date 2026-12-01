-- M1-8 (#43) 검수 반영 — 삭제는 지금 보이는 답(후보) 하나만
--
-- 사용자 검수: 다시 생성 10개를 다 쓴 뒤에도, 마음에 들지 않는 몇 개를 지우고 다시 생성할 수 있어야 한다.
-- 그래서 20261201000003의 delete_message(그 seq의 후보까지 모두 지움)를 바꾼다.
--
-- 1) public.delete_message(채팅방, 메시지) → {"seq", "selected": 새로 고른 후보 | null}
--    - 화면에 보이는 메시지(선택된 후보) 하나만 소프트 삭제(deleted_at = now(), is_selected = false).
--    - 같은 seq에 남은 후보가 있으면 그중 하나를 고른다: 지운 것 바로 앞 번호, 없으면 바로 뒤 번호.
--      남은 후보가 없으면 그 seq는 대화에서 빠진다.
--    - 반환 타입이 바뀌어(bigint → jsonb) drop 후 다시 만든다.
-- 2) public.begin_regenerate: 10개 한도는 지우지 않은 후보만 세고, 다음 번호는 지운 행까지 보고 정한다.
--    (지운 행도 (room_id, seq, variant) 유니크 인덱스에 남아 있어 번호를 다시 쓰면 겹친다.)
--
-- security invoker, 방 행 잠금, 오류 코드(P0002 / 22023)는 이전과 같다.

drop function if exists public.delete_message(uuid, uuid);

create function public.delete_message(p_room_id uuid, p_message_id uuid)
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

  -- 개수(10개 한도)는 지우지 않은 후보만, 다음 번호는 지운 것까지 보고 정한다
  -- ((room_id, seq, variant) 유니크 인덱스에는 지운 행도 들어 있어 번호를 다시 쓰면 겹친다)
  select count(*) filter (where m.deleted_at is null), max(m.variant) into v_count, v_max
    from public.messages m
   where m.room_id = p_room_id and m.seq = v_last.seq;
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
