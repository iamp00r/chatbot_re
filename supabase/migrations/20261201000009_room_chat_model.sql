-- M1-15 채팅 모델 선택: 채팅방마다 답할 모델을 고른다(대화 도중에도 바꿀 수 있다).
--
-- rooms.chat_model
--   null  → 기본 모델(환경 변수 LLM_CHAT_MODEL, 지금은 google:gemini-3.5-flash)
--   값    → 허용 목록 2개 중 하나. 그 밖의 값은 check 제약이 막는다
--           (방 주인은 rooms_update 정책으로 PostgREST에서 직접 고칠 수 있으므로, 비싼 모델을
--            마음대로 넣지 못하게 DB가 지킨다. 서버도 같은 목록으로 한 번 더 거른다: src/lib/chat/models.ts)
-- 허용 목록을 바꿀 때는 이 제약과 src/lib/chat/models.ts의 CHAT_MODELS를 함께 고친다.

alter table public.rooms add column if not exists chat_model text;

alter table public.rooms drop constraint if exists rooms_chat_model_allowed;
alter table public.rooms add constraint rooms_chat_model_allowed
  check (chat_model is null or chat_model in ('google:gemini-3.5-flash', 'anthropic:claude-sonnet-5-5'));
