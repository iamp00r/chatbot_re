---
paths:
  - "src/lib/llm/**"
  - "src/lib/chat/**"
  - "src/lib/memory/**"
  - "src/lib/safety/**"
  - "src/app/api/llm/**"
  - "src/app/api/rooms/**"
  - "tests/unit/llm-*"
  - "eval/**"
---

# LLM 호출 규칙 (M0-5에서 정함, 상세: docs/작업기록/M0-5_LLM_게이트웨이.md)

- LLM은 반드시 `src/lib/llm/gateway.ts`의 `generate` · `generateStructured` · `stream`으로 부른다. 공급사 SDK(`@ai-sdk/google` 등)를 직접 부르지 않는다. 그래야 `generation_logs`에 남는다.
- `ctx`에 `roomId` · `messageId` · `injectedMemoryIds` · `injectedEdgeIds`를 넘긴다(F-ME-9 프롬프트 검사기).
- 스트리밍 라우트: `const s = await stream(ctx, input, { onSettled })` → `after(() => s.logged)` → `createUIMessageStream` + `toUIMessageStream({ stream: s.result.stream })` + `createUIMessageStreamResponse`(`toUIMessageStreamResponse()`는 v7에서 deprecated). 스트림은 끝까지 읽혀야 기록된다. 결과를 DB에 저장할 때는 `onSettled`(로그 직전, 완료·오류·중단 모두, 받은 글 전체)에서 저장하고 메시지 id를 돌려준다. 예시 `src/app/api/rooms/[id]/generate/route.ts`.
- 일일 토큰 한도(`DAILY_TOKEN_LIMIT`, 넘으면 429)는 생성 API에서 검사한다. 게이트웨이는 한도를 모른다.
- **AI SDK는 v7**이다. 학습 데이터와 이름이 다르다: `system`→`instructions`, `onFinish`→`onEnd`, `fullStream`→`stream`, `usage.cachedInputTokens`→`usage.inputTokenDetails.cacheReadTokens`, 구조화 출력은 `generateText({ output: Output.object({ schema }) })`, 스키마 불일치는 `NoObjectGeneratedError`. 모를 때는 `node_modules/ai/docs/`를 grep 한다.
- E2E는 `E2E_FAKE_LLM=1`이면 `chat` 용도가 가짜 모델(`src/lib/llm/fake.ts`)로 돈다.
- 테스트는 키 없이: `ai/test`의 `MockLanguageModelV4`를 `ctx.model`로, 가짜 저장 함수를 `ctx.logWriter`로 넣는다. 예시는 `tests/unit/llm-gateway.test.ts`.
- 모델은 `LLM_CHAT_MODEL` 등 `"공급사:모델명"`(공급사 `google` · `deepseek` · `anthropic` · `openai`). 한 호출만 다른 모델로 부를 때는 `ctx.useModel`, 추론 정도는 입력의 `reasoning`(모델 비교 M1-13 `src/app/compare/actions.ts`). 새 공급사는 `config.ts`의 `PROVIDERS`·`PROVIDER_KEY_ENV`와 `gateway.ts`의 registry에 함께 추가한다.
- 단가는 `src/lib/llm/prices.ts`(2026-11-30 확인). 비용을 말하기 전에 공식 가격 페이지를 다시 확인한다.
- Gemini 키의 AI Studio 프로젝트는 선불(prepay) 크레딧이다. `Your prepayment credits are depleted`가 나오면 사용자에게 충전을 안내한다(코드 문제 아님).
- 잠긴(locked) 기억은 자동 파이프라인이 절대 덮어쓰지 않는다. 추출 결과는 Zod 검증 + id 화이트리스트를 거친다.
