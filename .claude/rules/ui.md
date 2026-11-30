---
paths:
  - "src/components/**"
  - "src/app/**/*.tsx"
---

# UI 규칙

- shadcn/ui(new-york, neutral). 이 클라우드 환경에서는 `ui.shadcn.com`이 막혀 있어 `npx shadcn add`가 안 된다. `src/components/ui/`의 기존 파일과 같은 형식으로 직접 작성한다.
- 폰트는 외부 다운로드 없이 한글 시스템 폰트 스택.
- 화면이 바뀌는 PR은 스크린샷을 붙인다(Playwright, deviceScaleFactor 2).
