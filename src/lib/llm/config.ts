/**
 * 용도별 모델 설정 (명세서 §2.1).
 * 모델은 코드가 아니라 환경 변수에서 고른다. 값 형식은 `"공급사:모델명"` (예: `google:gemini-3.5-flash-lite`).
 * 모델을 바꿀 때는 `.env.local`과 Vercel 환경 변수만 고치고 Redeploy 한다.
 */

/** 지원하는 공급사. 새 공급사는 여기와 `gateway.ts`의 registry에 함께 추가한다. */
export const PROVIDERS = ["google", "deepseek", "anthropic", "openai"] as const;
export type ProviderId = (typeof PROVIDERS)[number];

/** 설정으로 모델을 고르는 용도. */
export const MODEL_PURPOSES = ["chat", "extract", "summarize"] as const;
export type ModelPurpose = (typeof MODEL_PURPOSES)[number];

/**
 * `generation_logs.purpose`에 남는 값. 모델 용도 + 모더레이션 + 검수용 테스트 호출.
 * `test`는 `/api/llm/ping`(M0-5 확인용)에서만 쓴다. `compare`는 모델 블라인드 비교(M1-13).
 * `eval`은 평가 하네스의 채점 호출(M2-12, `eval/`). 평가용 로컬 DB에만 남는다.
 * `reflect`는 성찰(M2-20) — 모델은 요약과 같다(Flash-Lite).
 * `draft`는 AI 캐릭터·작품 초안(M2.5-2·3) — 모델은 채팅과 같다(`purpose: "chat"`, 새 환경 변수 없음).
 */
export type LogPurpose =
  | ModelPurpose
  | "moderate"
  | "test"
  | "compare"
  | "eval"
  | "reflect"
  | "draft";

/** "공급사:모델명" 형식의 모델 ID */
export type ModelId = `${ProviderId}:${string}`;

export const MODEL_ENV: Record<ModelPurpose, string> = {
  chat: "LLM_CHAT_MODEL",
  extract: "LLM_EXTRACT_MODEL",
  summarize: "LLM_SUMMARY_MODEL",
};

/** 공급사별 API 키 환경 변수 (AI SDK 공급사 패키지가 이 이름을 기본으로 읽는다). */
export const PROVIDER_KEY_ENV: Record<ProviderId, string> = {
  google: "GOOGLE_GENERATIVE_AI_API_KEY",
  deepseek: "DEEPSEEK_API_KEY",
  anthropic: "ANTHROPIC_API_KEY",
  openai: "OPENAI_API_KEY",
};

export class LlmConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmConfigError";
  }
}

function isProvider(value: string): value is ProviderId {
  return (PROVIDERS as readonly string[]).includes(value);
}

/** `"google:gemini-x"` → `{ provider: "google", model: "gemini-x" }`. 형식이 틀리면 LlmConfigError. */
export function parseModelId(value: string): { provider: ProviderId; model: string; id: ModelId } {
  const trimmed = value.trim();
  const sep = trimmed.indexOf(":");
  if (sep <= 0 || sep === trimmed.length - 1) {
    throw new LlmConfigError(
      `모델 값 "${trimmed}"의 형식이 틀렸습니다. "공급사:모델명"으로 적어 주세요 (예: google:gemini-3.5-flash-lite).`,
    );
  }
  const provider = trimmed.slice(0, sep);
  const model = trimmed.slice(sep + 1);
  if (!isProvider(provider)) {
    throw new LlmConfigError(
      `지원하지 않는 공급사 "${provider}"입니다. 가능한 값: ${PROVIDERS.join(", ")}.`,
    );
  }
  return { provider, model, id: `${provider}:${model}` };
}

type Env = Record<string, string | undefined>;

/** 용도에 맞는 모델 ID를 환경 변수에서 읽는다. 비어 있거나 형식이 틀리면 LlmConfigError. */
export function getModelId(purpose: ModelPurpose, env: Env = process.env): ModelId {
  const name = MODEL_ENV[purpose];
  const value = env[name];
  if (!value?.trim()) {
    throw new LlmConfigError(
      `${name}이(가) 비어 있습니다. .env.local(로컬)과 Vercel 환경 변수에 "공급사:모델명"으로 넣어 주세요.`,
    );
  }
  return parseModelId(value).id;
}

/** 모델의 공급사 API 키가 있는지 확인한다(값은 보지 않고 존재만). 없으면 LlmConfigError. */
export function assertProviderKey(modelId: ModelId, env: Env = process.env): void {
  const { provider } = parseModelId(modelId);
  const name = PROVIDER_KEY_ENV[provider];
  if (!env[name]?.trim()) {
    throw new LlmConfigError(
      `${name}이(가) 없습니다. ${provider} API 키를 .env.local과 Vercel 환경 변수에 넣어 주세요.`,
    );
  }
}
