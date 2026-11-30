---
paths:
  - "tests/e2e/**"
  - "playwright.config.ts"
---

# E2E 규칙

- E2E는 프로덕션 빌드 + 가짜 Supabase(`tests/e2e/support/fake-supabase.mjs`)로 돈다. CI에 비밀값이 필요 없다.
- 새 Supabase 호출(Auth·REST 경로)을 E2E에서 쓰면 가짜 서버에도 그 경로를 추가한다.
- E2E에서 실제 LLM을 부르지 않는다. LLM이 필요한 화면은 가짜 응답 경로를 만든다.
- 이 클라우드 환경에서는 Chromium 버전이 달라 `PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm e2e --trace off`로 실행한다.
