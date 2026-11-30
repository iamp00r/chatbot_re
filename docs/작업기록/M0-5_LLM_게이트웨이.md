# M0-5 LLM 게이트웨이 — 모델 설정, 생성·구조화·스트리밍, generation_logs 기록

| PR | 이슈 | 완료일 | 주요 파일 |
|---|---|---|---|
| #21 | #10 | 2026-11-30 | `src/lib/llm/{config,gateway,log,prices}.ts`, `src/app/api/llm/ping/route.ts`, `tests/unit/llm-*.test.ts` |

## 개요

앱의 **모든 LLM 호출이 지나는 단일 통로**를 만들었다. 이후 채팅(M1-5), 기억 추출(M2), 요약, 평가 하네스는 공급사 SDK를 직접 부르지 않고 이 게이트웨이의 함수 세 개만 쓴다.

- 어떤 모델을 쓸지는 **환경 변수**(`LLM_CHAT_MODEL=google:gemini-3.5-flash-lite`)가 정한다. 코드를 고치지 않고 모델을 바꿀 수 있다 → M1-13 블라인드 비교, 평가 하네스의 모델 비교가 쉬워진다.
- 호출마다 `generation_logs`에 한 행: 프롬프트 전체, 모델, 토큰, 첫 토큰 시간(TTFT), 총 시간, 종료 이유, **실패 시 오류**. "왜 이런 답이 나왔나"(F-ME-9 프롬프트 검사기)와 비용 집계의 원천이 된다.
- 검수용 `/api/llm/ping`: 로그인한 사용자가 브라우저에서 열면 실제 모델을 한 번 짧게 불러 결과와 로그 id를 보여 준다.

```
호출부(채팅·추출…) ─► gateway.generate / generateStructured / stream
                        │ ① config: purpose → env → "google:모델명"
                        │ ② registry: "google:모델명" → AI SDK 모델 객체
                        │ ③ AI SDK generateText / streamText  ──► Google·DeepSeek
                        │ ④ 시간·토큰 측정
                        └ ⑤ log: generation_logs INSERT (성공·실패 모두, 1회)
```

## 구현 내용

### 1. 모델 설정 (`src/lib/llm/config.ts`)

용도 세 가지(`chat`, `extract`, `summarize`)마다 환경 변수 하나. 값은 `"공급사:모델명"`.

```ts
export const MODEL_ENV = { chat: "LLM_CHAT_MODEL", extract: "LLM_EXTRACT_MODEL", summarize: "LLM_SUMMARY_MODEL" };

export function getModelId(purpose: ModelPurpose, env = process.env): ModelId {
  const value = env[MODEL_ENV[purpose]];
  if (!value?.trim()) throw new LlmConfigError(`${name}이(가) 비어 있습니다. …`);
  return parseModelId(value).id;   // 형식·공급사 검사
}
```

- `parseModelId`는 **첫 번째 콜론**에서만 나눈다(모델명에 콜론이 들어가도 안전). 모르는 공급사(`openai:` 등)는 바로 오류 — 오타가 배포 후 첫 호출에서야 드러나는 일을 줄인다.
- `env`를 인자로 받게 해서 테스트에서 `process.env`를 건드리지 않고 검사한다.
- `assertProviderKey`: 키 **값은 보지 않고 존재만** 확인한다. 검수 경로가 "키가 없다"를 친절하게 알려 주는 데 쓴다.
- `LogPurpose = ModelPurpose | "moderate" | "test"`: 로그의 `purpose` 칸은 모델 고르기와 별개다. 검수 호출은 채팅 모델을 쓰지만 로그에는 `test`로 남겨 실제 채팅 통계와 섞이지 않게 했다.

### 2. 게이트웨이 (`src/lib/llm/gateway.ts`)

#### 2.1 provider registry

```ts
const registry = createProviderRegistry({ google, deepseek });
registry.languageModel("google:gemini-3.5-flash-lite");
```

AI SDK의 registry가 이미 `"공급사:모델명"` 형식을 쓴다(구분자 기본값 `:`). 그래서 환경 변수 값을 그대로 넘긴다. `google`·`deepseek` 기본 인스턴스는 **호출 시점에** `GOOGLE_GENERATIVE_AI_API_KEY`·`DEEPSEEK_API_KEY`를 읽으므로, 키가 없어도 앱 빌드·부팅은 된다(첫 호출에서 오류 → 기록).

#### 2.2 세 가지 호출 함수

| 함수 | 쓰는 곳(예정) | AI SDK | TTFT |
|---|---|---|---|
| `generate(ctx, input)` | 줄거리 요약, 검수 | `generateText` | 없음(null) |
| `generateStructured(ctx, {schema, schemaName, …})` | 기억 추출(§6.2) | `generateText({ output: Output.object({ schema }) })` | 없음 |
| `stream(ctx, input)` | 채팅 응답(§5.2) | `streamText` | 첫 `text-delta`까지 |

두 인자를 나눴다.
- `ctx`(CallContext): **누가·왜** — 용도, 방·메시지 id, 주입한 기억·관계 id(F-ME-9 추적용), 테스트용 주입(model, logWriter).
- `input`(PromptInput): **무엇을** — `instructions`, `prompt` 또는 `messages`(둘 중 하나만, 타입으로 강제), `maxOutputTokens`, `temperature`, `abortSignal`.

#### 2.3 실패도 기록한다

실패 지점이 네 군데이고 모두 한 행을 남긴 뒤 **원래 오류를 다시 던진다**(호출부가 처리 방법을 정한다).

| 실패 | 어디서 잡나 | 로그의 model / 토큰 |
|---|---|---|
| 모델 환경 변수 없음·형식 오류 | `resolveOrLog` | `(미설정:chat)` / null |
| 공급사 오류(키 틀림, 429, 5xx) | `try/catch`, 스트림은 `onError` | 모델 ID / null |
| 구조화 출력이 스키마와 다름 | `NoObjectGeneratedError` | 모델 ID / **오류에 담긴 토큰 수** |
| 사용자가 중단 | `onAbort` | `finish_reason = aborted` |

```ts
} catch (error) {
  // v7은 스키마 검증 실패를 generateText 안에서 NoObjectGeneratedError로 던진다. 오류에 담긴 토큰 수를 쓴다.
  if (NoObjectGeneratedError.isInstance(error)) {
    tokens = usageToTokens(error.usage);
    finishReason = error.finishReason ?? null;
  }
  await safeWriteLog(writer, { …, error: errorToText(error) });
  throw error;
}
```

스키마 불일치는 **돈은 냈는데 결과를 못 쓴** 경우라 토큰 수를 꼭 남겨야 비용 집계가 맞는다.

#### 2.4 스트리밍: 콜백 세 개 중 먼저 온 하나만 기록

```ts
const result = streamText({
  model, instructions, prompt, abortSignal,
  onChunk: ({ chunk }) => {
    if (ttftMs === null && chunk.type === "text-delta") ttftMs = Math.round(performance.now() - started);
  },
  onEnd:   async (e) => finish(usageToTokens(e.totalUsage), e.finishReason, null),
  onError: async ({ error }) => finish(EMPTY_TOKENS, "error", errorToText(error)),
  onAbort: async () => finish(EMPTY_TOKENS, "aborted", "aborted: 사용자가 생성을 중단함"),
});
return { result, logged, modelId };
```

- `finish`는 `done` 플래그로 **한 번만** 기록한다(오류 뒤 끝 이벤트가 또 와도 중복 행이 생기지 않게).
- `logged`는 기록이 끝나면 풀리는 Promise(거부되지 않음). M1-5 라우트에서는 `after(() => s.logged)`로 응답을 보낸 뒤에도 서버리스 함수가 로그 저장을 마칠 때까지 살아 있게 한다.
- 스트림은 **누군가 끝까지 읽어야** 진행된다(AI SDK의 backpressure). 응답으로 흘려보내면 클라이언트가 읽고, 테스트에서는 `consumeStream()`으로 읽는다.

### 3. 로그 저장 (`src/lib/llm/log.ts`)

```ts
export type LogWriter = (entry: GenerationLogEntry) => Promise<string | null>;

export const dbLogWriter: LogWriter = async (entry) => {
  const [row] = await getDb().insert(generationLogs).values({ … }).returning({ id: generationLogs.id });
  return row?.id ?? null;
};

export async function safeWriteLog(writer, entry) {
  try { return await writer(entry); }
  catch (error) { console.error("[llm] generation_logs 저장 실패", error); return null; }
}
```

- `generation_logs`는 RLS로 사용자에게 **읽기만** 허용된 테이블이다(M0-2). 그래서 Supabase 클라이언트(anon 키 + 사용자 JWT)로는 쓸 수 없고, 서버의 Drizzle(`DATABASE_URL`, Postgres 관리자 접속 = RLS 우회)로 쓴다.
- 테이블에 `user_id`가 없다. 소유는 `room_id → rooms.owner_id`로 판정한다. M0-5 검수 호출은 방이 없어 `room_id = null`이고, 그래서 RLS상 **아무 사용자에게도 보이지 않는다**(Supabase Table Editor에서는 보인다 — 관리자 화면이라 RLS 우회).
- 로그 저장이 실패해도(DB 일시정지 등) **사용자 응답은 그대로** 돌려준다. 관측 기능이 본 기능을 깨뜨리면 안 되기 때문이다.

### 4. 단가표 (`src/lib/llm/prices.ts`)

```ts
export const MODEL_PRICES = {
  "google:gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cachedInput: 0.03 },  // $/100만 토큰
  …
};
estimateCostUsd(modelId, { inputTokens, outputTokens, cachedTokens })
// = ((입력 − 캐시) × 입력단가 + 캐시 × 캐시단가 + 출력 × 출력단가) / 1e6
```

비용을 DB에 저장하지 않고 **읽을 때 계산**한다. 단가가 바뀌거나 틀렸던 게 드러나도 과거 로그를 다시 계산할 수 있다. 단가표에 없는 모델은 `null`(0이 아니다 — "모름"과 "공짜"를 구분).

### 5. 검수 경로 (`src/app/api/llm/ping/route.ts`)

1. `connection()` — 빌드 때 미리 실행되지 않게(Cache Components, M0-4와 같은 이유)
2. `getSessionUser()` + `getProfile()` — 없으면 401. proxy가 이미 `/api/*` 비로그인을 막지만 **proxy는 낙관적 검사**라 여기서 다시 확인한다(M0-3 원칙). `requireProfile()`은 화면용이라 로그인 화면으로 redirect 하므로 API에서는 쓰지 않았다.
3. `?purpose=` 화이트리스트 검사 → 400
4. 모델·키 설정 확인 → 없으면 **변수 이름만** 담은 500(값은 담지 않는다)
5. `generate({ purpose, logPurpose: "test" }, { maxOutputTokens: 64, … })` → 결과 + 로그 id + 예상 비용
6. 공급사 오류는 502 + 일반 문구. 원문(키 일부가 섞일 수도 있는 메시지)은 응답이 아니라 `generation_logs.error`와 서버 로그에만.

GET으로 둔 이유: 사용자가 브라우저 주소창으로 바로 확인할 수 있어야 해서. 상태를 바꾸는 요청이지만(로그 1행, 소액 과금) 로그인 사용자 전용이고 출력 64토큰 상한이라 위험이 작다.

## 동작 방식

### 일반 생성 한 번

```
GET /api/llm/ping
 └ generate({purpose:"chat", logPurpose:"test"}, {instructions, prompt, maxOutputTokens:64})
    ├ getModelId("chat") → "google:gemini-3.5-flash-lite"
    ├ registry.languageModel(...) → Google 모델
    ├ t0 = performance.now()
    ├ generateText(...) ──HTTPS──► generativelanguage.googleapis.com
    ├ totalMs = now − t0, tokens = result.totalUsage
    └ INSERT generation_logs (purpose=test, model, prompt jsonb, tokens, total_ms, finish_reason=stop)
 ← {ok:true, text, logId, inputTokens, outputTokens, totalMs, estimatedCostUsd}
```

### 스트리밍(M1-5에서 쓸 모습)

```ts
const s = await stream({ purpose: "chat", roomId, messageId, injectedMemoryIds }, { instructions, messages, abortSignal: req.signal });
after(() => s.logged);
return s.result.toUIMessageStreamResponse();
```

## 설계 결정

| 결정 | 선택 | 대안 | 이유 |
|---|---|---|---|
| 모델 지정 | 환경 변수 `"공급사:모델명"` | 코드 상수, DB 설정 표 | 코드 변경 없이 교체. AI SDK registry 형식과 같아 변환 불필요. DB 설정은 MVP에 과함 |
| 공급사 연결 | AI SDK registry | 공급사별 switch 문 | 공급사 추가가 한 줄. 모델 ID 파싱을 SDK가 함 |
| 로그 저장 주입 | `ctx.logWriter`(기본 DB) | `vi.mock`으로 DB 모듈 교체 | 의존성이 함수 인자에 드러나 테스트가 단순. 평가 하네스(§11)에서 로그를 파일로 남길 때도 재사용 |
| 실패 처리 | 기록 후 원래 오류 다시 던짐 | 실패를 결과 객체로 반환 | 호출부마다 처리가 다름(채팅: 사용자에게 오류 표시, 추출: 재시도). 게이트웨이는 기록만 책임 |
| 로그 저장 실패 | 삼키고 서버 로그 | 같이 실패 | 관측이 본 기능을 깨면 안 됨 |
| 비용 | 읽을 때 계산 | `cost_usd` 칸 저장 | 단가 수정이 과거 로그에도 반영. DDL 변경 불필요 |
| TTFT 측정 | `onChunk`의 첫 `text-delta` | 응답 스트림을 감싸서 측정 | SDK 콜백이 가장 단순. 서버 기준(네트워크 왕복 제외)이라 공급사 지연을 정확히 봄 |
| 검수 경로 purpose | 로그에 `test` | `chat` 그대로 | 실제 채팅 통계와 섞이지 않게 |
| 스트림 기록 시점 | 끝·오류·중단 중 먼저 온 하나 | 끝에서만 | 중단·오류 건도 비용·지연 분석에 필요 |

## 문제와 해결

1. **AI SDK가 v7이었다.** 학습 데이터 기준(v4~v5)과 이름이 많이 다르다. `node_modules/ai/docs/08-migration-guides/23-migration-guide-7-0.mdx`와 타입 정의(`dist/index-*.d.ts`)로 확인했다.
   - `system` → `instructions`, `onFinish` → `onEnd`(별칭은 남아 있지만 폐기 예정), `fullStream` → `stream`
   - 사용량: `usage.cachedInputTokens` → `usage.inputTokenDetails.cacheReadTokens`
   - 가짜 모델: `MockLanguageModelV4`(`ai/test`). `usage`가 `{ inputTokens: { total, noCache, cacheRead, cacheWrite }, outputTokens: { total, text, reasoning } }` 형태이고 `finishReason`도 `{ unified, raw }` 객체다.
   - `@ai-sdk/google`의 `createGoogleGenerativeAI` → `createGoogle`로 이름이 바뀜(기본 `google` 인스턴스는 그대로라 영향 없음).
2. **스키마 불일치 시 토큰 수가 비었다.** 처음에는 `result.output`에 접근할 때 검증 오류가 난다고 보고 try 안에서 토큰을 먼저 담았는데, v7은 `generateText` **안에서** `NoObjectGeneratedError`를 던져 `result` 자체가 없었다. 테스트가 이를 잡았고, 오류 객체의 `usage`·`finishReason`을 읽게 고쳤다.
3. **E2E 브라우저 경로.** 이 클라우드 환경의 Chromium 버전이 Playwright 기대 버전과 달라 `PLAYWRIGHT_CHROMIUM_PATH=/opt/pw-browsers/chromium`으로 실행했다(`.claude/rules/e2e.md`에 기록, 코드 문제 아님).

## 테스트·검증

키 없이 **AI SDK 가짜 모델**로 검사한다. CI에 비밀값이 필요 없다.

| 파일 | 검사 |
|---|---|
| `tests/unit/llm-config.test.ts` | `"공급사:모델명"` 파싱(공백, 콜론 여러 개, 형식 오류, 모르는 공급사), 용도별 변수, 키 존재 확인 |
| `tests/unit/llm-prices.test.ts` | 100만 토큰 단가 계산, 캐시 할인, 캐시 단가 없음, 모르는 모델 → null |
| `tests/unit/llm-gateway.test.ts` | generate: 텍스트·토큰·로그 1행, 방·기억 id 전달, 공급사 오류 기록 후 throw, 환경 변수 없음 기록, 로그 저장 실패해도 응답 / structured: 검증 통과, 스키마 불일치 시 토큰 포함 기록 / stream: 토큰 흐름·TTFT ≤ 총 시간·1행, 첫 글자 지연(60ms)이 TTFT에 반영, 스트림 오류 기록, 중단 기록 |
| `tests/unit/llm-ping.test.ts` | 비로그인·프로필 없음 401(LLM 안 부름), 잘못된 purpose 400, 키 없음 500(변수 이름 안내), 성공 응답, 공급사 오류 원문이 응답에 없음 |

- 로컬: `format:check` · `lint` · `typecheck` · 단위 89개 통과 · E2E 10개 통과
- **실제 호출 확인(완료 조건 "테스트 호출 1회가 로그에 남음")은 사용자가 키를 넣고 한다** → `docs/05_배포.md` §7.5

## 검수 중 질문과 답

- **Q. LLM 게이트웨이가 뭔가? 이번 단계에서는 무엇을 하나?**
  A. 앱의 모든 AI 호출이 지나는 창구다. 모델 교체(환경 변수 한 줄), 기록(`generation_logs`), 측정(시간·토큰·비용)을 한곳에서 한다. 화면 기능은 없고 M1 채팅·M2 기억 추출이 쓸 기반이다.
- **Q. 모델 테스트는 따로 안 하나?**
  A. 세 가지로 나뉜다. ① 코드 테스트: 이번에 가짜 모델로 완료. ② 연결 확인: 검수 때 사용자가 `/api/llm/ping`으로 한다. ③ 품질 비교: 캐릭터 대화가 생긴 뒤 M1-13 블라인드 비교와 평가 하네스(§11)에서 한다. 지금은 인사 한 줄밖에 비교할 게 없어 판단 근거가 안 된다.
- **Q. 환경 변수 값은 무엇을 넣나?**
  A. 키 1개(AI Studio에서 발급)와 모델 3개(`google:gemini-3.5-flash-lite`). 따옴표·공백 없이 넣는다. 나머지 변수는 아직 비워 둔다.
- **Q. `.env.local`과 Vercel에 넣었는데 미리보기에서 `LLM_CHAT_MODEL이(가) 비어 있습니다`가 뜬다.**
  A. 코드는 이 값을 요청할 때마다 `process.env`에서 읽는다(`NEXT_PUBLIC_`이 아니라 빌드 때 코드에 박히지 않는다). 그런데 Vercel은 **배포를 만들 때** 그 배포의 환경 변수를 고정한다. 그래서 변수를 넣은 뒤 **그 미리보기 배포**를 다시 배포해야 한다. Deployments 맨 위의 운영 배포를 다시 배포하면 미리보기에는 반영되지 않는다. 변수의 적용 환경에 Preview가 빠진 경우에도 같은 메시지가 난다. `.env.local`은 로컬 `pnpm dev`에만 쓰인다. → `docs/05_배포.md` §7.3 안내를 고쳤다.

- **Q. 미리보기를 다시 배포했더니 `LLM 호출 실패`(502)가 뜬다.**
  A. 설정은 읽혔고 Google이 요청을 거절한 것이다. `generation_logs.error`에 `AI_APICallError: Your prepayment credits are depleted`가 남아 있었다. 키를 만든 AI Studio 프로젝트가 선불 결제 방식인데 크레딧이 0이었다. 사용자가 결제를 연결해 해결했다. 이 실패 행은 "실패도 기록한다"는 설계가 실제로 동작함을 보여 준 첫 사례다.
- **Q. 돈이 얼마나 드나?**
  A. 확인 호출 1회 = 입력 21 + 출력 9토큰 = $0.0000288(약 0.04원). 채팅 1턴(입력 ~7k, 출력 ~0.4k)은 약 $0.003(약 4~5원), 1,000턴에 수천 원으로 예상한다. 선불이라 충전액 이상은 청구되지 않는다. M1에서 `DAILY_TOKEN_LIMIT`(하루 토큰 한도)를 생성 API에 붙인다. 검수 때 비용 값이 `0.000028800000000000002`로 보여서 `estimateCostUsd`를 소수 10자리로 반올림하게 고쳤다(부동소수점 오차: 0.1처럼 2진수로 정확히 못 나타내는 수를 곱하면 끝자리에 오차가 생긴다).

## 검수 결과

미리보기 `/api/llm/ping` 응답(2026-11-30):

```json
{"ok":true,"purpose":"chat","text":"안녕하세요, 연결이 정상적으로 확인되었습니다!","modelId":"google:gemini-3.5-flash-lite","inputTokens":21,"outputTokens":9,"cachedTokens":0,"ttftMs":null,"totalMs":1089,"finishReason":"stop"}
```

- 총 1.1초(서울 `icn1` → Google). 일반 생성이라 TTFT는 null. 스트리밍 TTFT는 M1-5에서 잰다.
- `generation_logs`: 실패 1행(크레딧 0) + 성공 1행. 완료 조건 충족.

## 명세서와 달라진 점

- `tokens.ts`(§14)는 만들지 않았다. 토큰 예산(`HISTORY_TOKEN_BUDGET` 등)은 프롬프트 조립(M1)에서 필요할 때 만든다.
- `log.ts`를 추가했다(로그 저장을 게이트웨이에서 분리해 바꿔 끼울 수 있게).
- 단가표는 `model_prices` 대신 `src/lib/llm/prices.ts`(§12 수정).
- `generation_logs.purpose`에 `test` 값을 추가했다(§12).
- 일일 토큰 한도(`DAILY_TOKEN_LIMIT` → 429)는 생성 API(M1-5)에 붙인다. 게이트웨이는 한도를 모른다.
- 모더레이션(`purpose = moderate`)은 아직 없다(M3 안전 항목).

## 개념 정리

- **LLM 게이트웨이 패턴**: 여러 공급사 SDK를 감싸는 얇은 층. 장점은 ① 모델 교체가 설정 변경 ② 관측(로그·비용·지연)을 한곳에서 ③ 재시도·한도 같은 정책을 한곳에. 상용 제품(LiteLLM, Vercel AI Gateway, Portkey)도 같은 아이디어다. 여기서는 별도 서버 없이 함수 계층으로 구현했다.
- **TTFT(Time To First Token)**: 요청부터 첫 토큰까지의 시간. 채팅 체감 속도를 좌우한다(M1-5 인수 조건 "첫 토큰 2초 이내 p50"). 총 시간은 출력 길이에 비례하지만 TTFT는 모델의 프롬프트 처리(prefill) 시간과 대기열에 좌우된다. 입력 토큰이 많으면(기억 주입) TTFT가 늘어난다 → 기억 예산(`MEMORY_TOKEN_BUDGET`)의 근거.
- **입력 캐시(prompt caching)**: 앞부분이 같은 프롬프트를 반복하면 공급사가 계산을 재사용하고 그 토큰을 싸게 받는다(`cacheReadTokens`). 캐릭터 설정·세계관처럼 안 바뀌는 부분을 프롬프트 **앞쪽에** 두면 캐시 적중이 늘어난다 — 프롬프트 조립(§8) 순서의 근거.
- **구조화 출력(structured output)**: 모델에 JSON 스키마를 주고 그 형식으로만 답하게 한다. 그래도 형식이 틀릴 수 있으므로 Zod로 다시 검증한다(명세 원칙 "LLM 출력은 검증 후 적용").
- **backpressure(배압)**: 스트림은 소비자가 읽는 속도만큼만 진행된다. 아무도 읽지 않으면 `onEnd`도 오지 않는다 → 스트림 결과는 반드시 응답으로 흘려보내거나 `consumeStream()`.
- **`after()`**(Next.js): 응답을 보낸 뒤에 실행할 작업을 등록한다. 서버리스에서 응답 후 함수가 바로 얼어붙는 것을 막아, 로그 저장·기억 추출을 응답 지연 없이 마칠 수 있다.
- **의존성 주입(DI)**: 함수가 쓰는 외부 자원(모델, DB 저장)을 인자로 받게 하면, 테스트에서 가짜로 바꿔 끼울 수 있다. 여기서는 `ctx.model`, `ctx.logWriter`.

## 참고

- 명세서 §2.1(LLM 구성), §4.2(`generation_logs`), §12(관측성·비용), §9(API)
- AI SDK 문서(설치본): `node_modules/ai/docs/03-ai-sdk-core/55-testing.mdx`, `45-provider-management.mdx`, `07-reference/01-ai-sdk-core/02-stream-text.mdx`, `08-migration-guides/23-migration-guide-7-0.mdx`
- 가격: https://ai.google.dev/gemini-api/docs/pricing , https://api-docs.deepseek.com/quick_start/pricing (2026-11-30 확인, 자주 바뀜)
