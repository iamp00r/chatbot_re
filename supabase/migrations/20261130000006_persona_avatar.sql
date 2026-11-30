-- M1-6 (#39) 페르소나 사진 — 채팅 화면에서 내 메시지 옆에 보인다.
-- 저장은 캐릭터 아바타와 같은 Storage `avatars` 버킷(`<사용자 id>/<무작위 id>.<확장자>`, 20261130000001_avatar_storage.sql).
-- 칸은 공개 주소 문자열. 화면은 우리 버킷 주소일 때만 그린다(src/lib/characters/avatar.ts isOwnStorageAvatarUrl).
-- 다시 실행해도 안전하다.

alter table public.personas add column if not exists avatar_url text;

alter table public.personas drop constraint if exists personas_avatar_url_len;
alter table public.personas add constraint personas_avatar_url_len
  check (char_length(avatar_url) <= 500);
