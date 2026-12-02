# CLAUDE.md — 가칭 Loom (AI 캐릭터 채팅)

세션을 시작하면 **`docs/00_프로젝트_컨텍스트.md`만** 읽는다. 다른 문서는 통째로 읽지 않고, 작업에 필요한 절만 찾아 읽는다(목차: `grep -n "^## \|^### " <파일>`). 반복 절차는 `.claude/skills/`(start-task · db-change · review-guide), 코드 규칙은 `.claude/rules/`(해당 파일을 다룰 때 자동으로 들어온다)에 있다.

## 협업 방식
- 사용자와는 **한국어**로 소통한다. 사용자는 기획 결정·검수·테스트, Claude는 문서·설계·구현.
- 매번 묻지 않고 합리적으로 판단해 진행하고, 판단한 내용을 알린다. 되돌리기 어렵거나 비용이 드는 결정만 먼저 묻는다.
- 사용자는 인프라(Supabase, Vercel, API 키)에 익숙하지 않을 수 있다. 화면 순서대로 쉽게 안내한다(`review-guide` 스킬).
- **API 키를 채팅에 붙여 넣게 하지 않는다.** 키는 사용자가 `.env.local`과 Vercel에 직접 넣는다. `.env*`는 커밋하지 않는다(`.env.example`만).
- 설계와 구현이 달라지면 `docs/`를 함께 고치고, 결정이 바뀌면 `docs/00`을 먼저 고친다.

## 기술 스택
Next.js 16(App Router, TS) · Tailwind 4 + shadcn/ui · Vercel AI SDK v7 · Supabase(Postgres, Auth, RLS) · Drizzle · Zod · TanStack Table · React Flow · Vitest · Playwright · pnpm

## Git 규칙 (상세: `start-task` 스킬, `docs/04_협업규칙.md`)
- **이슈 → 브랜치 → PR**. `main`에 직접 푸시하지 않는다. 머지는 사용자가 Squash and merge.
- 브랜치 `<이슈번호>/<종류>-<영역>-<설명>` (종류: feat·fix·docs·refactor·test·chore / 영역: ai·fe·be·common). 클라우드 세션이 자동으로 정해 주는 브랜치(`claude/…`)는 쓰지 않는다. 이 규칙대로 새로 만든다.
- 커밋 `<종류>(<영역>): <요약> (#이슈번호)`. PR 본문에 `Closes #이슈번호`, 라벨은 종류 1개 + `area:*` 1개 이상.

## 규칙
- Next.js 16·AI SDK v7은 학습 데이터와 API가 다르다. `node_modules/next/dist/docs/`, `node_modules/ai/docs/`를 확인한다(`AGENTS.md`).
- PR 전에 `pnpm format:check && pnpm lint && pnpm typecheck && pnpm test && pnpm e2e` 통과(CI와 같음).
- 백로그 항목(또는 묶음, 예: M2 묶음 A~E)을 끝내는 PR에는 개발 일지 `docs/작업기록/<ID>_<제목>.md`를 함께 넣는다(사용자가 공부할 수 있게 기술적으로, 검수 중 질문과 답 포함).
- 새 LLM 호출 경로는 반드시 `generation_logs`에 기록한다(게이트웨이 사용).
- 잠긴(locked) 기억은 자동 파이프라인이 절대 덮어쓰지 않는다.
