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
- 만드는 흐름(온보딩·캐릭터·작품·대화 시작) 자체를 검사하지 않는 테스트는 화면으로 준비하지 않고 `tests/e2e/support/seed.ts`의 `seedRoom`으로 가짜 Supabase에 바로 넣는다(앱의 `validate*`·`to*Row`로 행을 만들어 모양이 같다). 만드는 흐름은 characters·stories·rooms·personas spec이 화면으로 검사한다(#67).
- CI는 워커 4개(`playwright.config.ts`)라 테스트가 동시에 돈다. 중단·스트리밍처럼 시간에 기대는 검사는 "그 순간의 화면"이 아니라 서버가 저장한 결과를 기준으로 기다린다(`expect.poll`, `toHaveText`).
