import type { ModelId } from "./config";

/**
 * 모델 단가 (명세서 §12의 `model_prices`). 단위: 미화 달러 / 100만 토큰.
 * 비용은 DB에 저장하지 않고, `generation_logs`의 토큰 수에 이 표를 곱해 읽을 때 계산한다.
 * → 단가가 바뀌어도 과거 로그를 다시 계산할 수 있다.
 *
 * 2026-11-30 확인. 가격은 자주 바뀌므로 비용을 따질 때는 공식 페이지를 다시 확인한다.
 * - Google: https://ai.google.dev/gemini-api/docs/pricing
 * - DeepSeek: https://api-docs.deepseek.com/quick_start/pricing (시간대별 차등. 여기에는 비싼 피크 값을 적는다)
 * - Anthropic: https://platform.claude.com/docs/en/about-claude/pricing (2026-12-01 추가. Haiku 5.5는 프롬프트 10만 토큰 이하 값,
 *   캐시 읽기는 입력의 0.1배)
 * - OpenAI: https://platform.openai.com/docs/pricing (2026-12-01 추가. 공식 페이지는 이 작업 환경에서 열리지 않아
 *   여러 가격 집계 사이트가 일치하는 값을 적었다. 비용을 따지기 전에 공식 페이지로 다시 확인한다)
 */
export type ModelPrice = {
  /** 입력(캐시 미적중) */
  input: number;
  /** 출력(추론 토큰 포함) */
  output: number;
  /** 입력 중 캐시 적중분. 없으면 input 단가로 계산 */
  cachedInput?: number;
};

export const MODEL_PRICES: Partial<Record<ModelId, ModelPrice>> = {
  "google:gemini-3.5-flash-lite": { input: 0.3, output: 2.5, cachedInput: 0.03 },
  "google:gemini-3.1-flash-lite-preview": { input: 0.25, output: 1.5 },
  "google:gemini-3.5-flash": { input: 1.5, output: 9.0 },
  "deepseek:deepseek-v4-flash": { input: 0.28, output: 1.32, cachedInput: 0.0056 },
  "anthropic:claude-haiku-5-5": { input: 0.1, output: 0.5, cachedInput: 0.01 },
  "anthropic:claude-sonnet-5-5": { input: 2.0, output: 10.0, cachedInput: 0.1 },
  "openai:gpt-6-luna": { input: 0.1, output: 0.5, cachedInput: 0.01 },
  "openai:gpt-6.1-sol": { input: 2.0, output: 10.0 },
};

export type TokenUsage = {
  inputTokens: number | null;
  outputTokens: number | null;
  /** 입력 중 캐시에서 읽은 토큰 (inputTokens에 포함된 값) */
  cachedTokens: number | null;
};

/**
 * 호출 1회의 예상 비용(달러). 단가표에 없는 모델이면 null.
 * 입력 비용 = (입력 − 캐시) × 입력 단가 + 캐시 × 캐시 단가
 */
export function estimateCostUsd(
  modelId: string,
  usage: TokenUsage,
  prices: Partial<Record<string, ModelPrice>> = MODEL_PRICES,
): number | null {
  const price = prices[modelId];
  if (!price) return null;
  const input = usage.inputTokens ?? 0;
  const cached = Math.min(usage.cachedTokens ?? 0, input);
  const output = usage.outputTokens ?? 0;
  const cost =
    (input - cached) * price.input +
    cached * (price.cachedInput ?? price.input) +
    output * price.output;
  // 부동소수점 오차(0.0000288000…02) 정리: 소수 10자리(1e-10달러)까지만 남긴다
  return Math.round((cost / 1_000_000) * 1e10) / 1e10;
}
