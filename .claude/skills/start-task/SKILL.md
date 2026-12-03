---
name: start-task
description: 이 저장소에서 새 작업(백로그 항목, 버그, 문서)을 시작해 PR까지 올리는 절차. "다음 작업 진행해 줘", "M1-5 시작", "이슈 만들고 PR 올려 줘"처럼 작업을 시작하거나 PR을 만들 때 쓴다.
---

# 작업 시작 → PR

규칙 원본: `docs/04_협업규칙.md`. 백로그 항목 하나 = 이슈 하나 = PR 하나(큰 항목도 쪼개지 않는다). 백로그에 **묶음**(M2 A~E 등)이 있으면 묶음 하나 = 이슈 하나 = PR 하나 — 시작할 때 정할 것을 한 번에 묻고, 세부는 Claude가 DB·테스트로 확인해 보고하며, "확인 방법"은 3~5개.

## 1. 준비
1. `docs/00_프로젝트_컨텍스트.md`의 "다음 할 일"에서 할 일을 고른다.
2. 이전 PR이 머지됐는지 확인한다(`mcp__github__pull_request_read`). 안 됐으면 같은 문서를 고치는 작업은 사용자에게 먼저 머지를 부탁한다.
3. `docs/03_MVP.md`에서 그 항목의 인수 조건을 읽는다. `docs/02_기술명세서.md`는 **해당 절만** 찾아 읽는다(`grep -n "^## \|^### "`로 목차를 보고 `sed -n`으로 범위만). 문서를 통째로 읽지 않는다.

## 2. 이슈
- 있으면 읽고, 없으면 만든다(`.github/ISSUE_TEMPLATE/task.md` 양식: 목표 / 할 일 / 완료 조건 / 참고).
- 제목: `[종류] M?-? 요약` (백로그 ID가 있으면 넣는다).
- 라벨: 종류 1개(`feat` `fix` `docs` `refactor` `test` `chore`) + 영역 1개 이상(`area:ai` `area:fe` `area:be` `area:common`).

## 3. 브랜치
```bash
git fetch origin main && git checkout -b <이슈번호>/<종류>-<영역>-<영어-설명-3~5단어> origin/main
```
- 맨 앞에 `#`를 붙이지 않는다. 예: `12/feat-fe-chat-streaming-ui`

## 4. 구현·커밋
- 새 라이브러리는 설치 후 `node_modules`의 문서·타입으로 API를 확인한다(학습 데이터와 다를 수 있음). Next.js 16은 `node_modules/next/dist/docs/`.
- 커밋은 작게 자주: `<종류>(<영역>): <요약> (#이슈번호)`. 시스템이 알려 준 attribution 줄을 끝에 붙인다.
- 새 LLM 호출은 게이트웨이로(`.claude/rules/llm.md`). 새 환경 변수는 `.env.example`에 추가하고 사용자에게 `.env.local`과 Vercel(Production·Preview 둘 다) 입력을 안내한다.
- DB를 바꾸면 `db-change` 스킬.
- 설계와 구현이 달라지면 `docs/02`를 고치고, 결정이 바뀌면 `docs/00`을 먼저 고친다.

## 5. 검사 (CI와 같음, 모두 통과해야 PR)
```bash
pnpm format && pnpm format:check && pnpm lint && pnpm typecheck && pnpm test
```
```bash
PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium pnpm e2e --trace off
```
- 인증·RLS를 건드렸으면 `security-review`를 돌린다.

## 6. 개발 일지 (백로그 항목·묶음을 끝내는 PR만, 묶음이면 묶음마다 한 파일)
- `docs/작업기록/<ID>_<제목>.md`, 양식은 `docs/작업기록/README.md`. README 목차에 줄을 추가한다.
- 사용자가 공부할 수 있게 기술적으로: 핵심 코드 발췌, 동작 흐름, 설계 결정과 대안(표), 겪은 문제와 해결, 테스트, 명세와 달라진 점, 개념 정리.
- PR 번호는 PR을 연 뒤 채운다. 검수 중 나온 질문과 답은 "검수 중 질문과 답" 절에 추가한다.

## 7. PR
- `.github/pull_request_template.md`의 제목 구성을 따른다: 요약 / 관련 이슈(`Closes #N`) / 변경 사항 / 확인 방법 / 체크리스트.
- 제목은 커밋 형식과 같게. 라벨은 이슈와 같게(`mcp__github__issue_write`로 PR 번호에 단다).
- "확인 방법"은 `review-guide` 스킬대로 쓴다(미리보기 주소를 정확히).
- 끝에 시스템이 알려 준 PR attribution 줄을 붙인다.

## 8. 사용자 검수 후
- 검수 통과 → `docs/00` "현재 상태"에 결과(확인한 내용, 수치)를 적고 "다음 할 일"을 다음 항목으로 바꿔 같은 PR에 푸시한다(`CLAUDE.md`에는 진행 상태를 적지 않는다).
- 머지는 사용자가 한다(Squash and merge). Claude는 머지하지 않는다.
