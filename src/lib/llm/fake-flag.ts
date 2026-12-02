/**
 * E2E용 가짜 채팅 모델 스위치. `E2E_FAKE_LLM=1`일 때만 켜진다(playwright.config.ts가 넣는다).
 * 가짜 모델 본체(`fake.ts`)는 켜졌을 때만 불러온다.
 * 운영·미리보기 배포에는 이 환경 변수를 넣지 않는다.
 */
export const FAKE_MODEL_ID = "fake:e2e";

export function isFakeLlmEnabled(env: Record<string, string | undefined> = process.env): boolean {
  return env.E2E_FAKE_LLM === "1";
}

/** 가짜 모델로 부른 호출인지(고른 모델이 붙은 `fake:e2e@…` 포함, M1-15) */
export function isFakeModelId(modelId: string): boolean {
  return modelId === FAKE_MODEL_ID || modelId.startsWith(`${FAKE_MODEL_ID}@`);
}
