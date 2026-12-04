# 평가 하네스 (M2-12, 명세 §11)

"기억이 있으면 무엇이 얼마나 좋아지는가"를 문항 6축 점수로 잰다. 운영 DB는 쓰지 않고, 빈 로컬 Postgres에
마이그레이션을 깔아 실제 채팅과 같은 DB 함수·기억 파이프라인(추출·요약·검색)을 그대로 돌린다.

## 흐름

1. `scenarios/*.yaml` — 작품·캐릭터·페르소나 + **고정 대본**(사용자·캐릭터 대사 모두) + 문항
2. 대본 재생 — 메시지를 하나씩 넣고 캐릭터 답마다 추출(6메시지마다)·요약(20메시지마다)을 실제 LLM으로 돌린다
3. 문항 — 대본 끝에 문항 대사를 붙여 조건 A/B/C로 캐릭터 답을 받는다(반복 `--reps`)
   - A 최근 대화만 / B + 줄거리 / C + 구조화 기억(검색 → 기억 블록). 대화는 셋 다 같다
   - 실험 조건(`--conditions`로 켬): CA = C + 말투 고정 한 줄(운영에 채택), CR = C + 성찰 "지금의 캐릭터"(재생 중 성찰도 돌린다, M2-20)
4. 채점 — LLM이 답을 기준(`pass`)과 정답 사실(`facts`)로 통과/실패 판정. 조건은 모른다
5. `reports/<label>.md`(리포트) + `<label>.json`(원자료: 답·채점·추출된 기억)

문항 6축: 기억(묻으면 답함) · 기억(스스로 씀) · 경계(모르면 모름) · 갱신(지금 상태) · 감정·관계 · 페르소나(말투).
문항 대사에는 정답 낱말을 넣지 않는다(단위 테스트가 검사).

## 실행

```bash
# 1) 로컬 Postgres(pgvector 필요)에 평가용 DB 만들기
DATABASE_URL=postgres://postgres:postgres@localhost:5432/postgres pnpm eval:db

# 2) 키 없이 하네스만 확인(가짜 모델)
EVAL_DATABASE_URL=postgres://postgres:postgres@localhost:5432/loom_eval pnpm eval -- --label dry --fake --reps 1

# 3) 실제 실행 (GOOGLE_GENERATIVE_AI_API_KEY 필요)
EVAL_DATABASE_URL=postgres://postgres:postgres@localhost:5432/loom_eval pnpm eval -- --label v1

# 4) 추출 검수표(M2-13): 표본 50개
pnpm eval:review -- --label v1
```

옵션: `--reps N`(기본 3), `--only <시나리오 id,…>`, `--conditions A,C`, `--concurrency 4`, `--history-budget 500`.
모델은 환경 변수(`LLM_CHAT_MODEL`, `LLM_EXTRACT_MODEL`, 채점 `EVAL_JUDGE_MODEL`), 기본은 운영과 같은
Gemini Flash(채팅·채점)와 Flash-Lite(추출·요약).

### 최근 대화 예산을 500토큰으로 줄인 이유

대본의 캐릭터 답은 읽기 쉽게 짧게(30~80자) 썼다. 실제 답은 약 800자라 운영 예산(3,000토큰)에는 3~4턴만 들어가지만,
대본에서는 80메시지가 거의 다 들어가 버린다. 평가는 약 10턴(20메시지)이 들어가는 500토큰으로 맞췄다 —
운영보다 넉넉하므로 기억의 효과를 **작게** 재는 쪽이다. 리포트의 "최근 대화 밖" 표시는 문항의 근거 턴이 실제로
프롬프트에 들어갔는지를 문항마다 계산한 것이다.

## 파일

| 파일 | 하는 일 |
|---|---|
| `run.ts` | 실행기(재생 → 문항 → 채점 → 리포트) |
| `extract-review.ts` | 추출 검수표(M2-13) |
| `lib/scenario.ts` | 시나리오 형식(Zod)·불러오기 |
| `lib/replay.ts` | 방 만들기·대본 재생·기억 재료 읽기(DB) |
| `lib/conditions.ts` | 조건 A/B/C/CA/CR 프롬프트(생성 API와 같은 검색·조립) |
| `lib/judge.ts` | 채점 프롬프트·스키마 |
| `lib/report.ts` | 집계·마크다운 |
| `lib/extract-stats.ts` | 대상 누락 지표·표본 뽑기 |
| `lib/fake.ts` | `--fake` 가짜 모델 |

## 지금까지의 실행

| 리포트 | 무엇 | 결과 요약 |
|---|---|---|
| `reports/v1-baseline.md` | A/B/C 기준선(extract-v2) | 전체 A 25% · B 49% · C 84%. 페르소나만 C 33% |
| `reports/v1-baseline-extract-review.md` | 추출 검수 1회차(50개) | 정밀도 78% — 한 번뿐인 일 저장이 대부분 |
| `reports/v2-reflection.md` | 성찰(CR)·말투 고정(CA) 비교 | 전체 C 81% · CR 83% · **CA 87%** → 말투 고정 채택, 성찰은 보류 |
| `reports/v3-extract.md`, `v3-extract-extract-review.md` | 추출 프롬프트 v3(C·CA) | 전체 C 84% · CA 87%, 기억 70 → 53, 추출 정밀도 90% |

자세한 해석은 개발 일지 `docs/작업기록/M2-E_수치로_증명.md`.
