import { getModelId, parseModelId, type ModelId } from "@/lib/llm/config";

/**
 * 채팅방에서 고를 수 있는 모델 (M1-15, 결정 `docs/decisions/2026-12-01_기본_채팅_모델.md`).
 * DB의 check 제약 `rooms_chat_model_allowed`(마이그레이션 `20261201000009_room_chat_model.sql`)와 같은 목록이다.
 * 목록을 바꿀 때는 둘을 함께 고친다(`tests/unit/chat-models.test.ts`가 마이그레이션과 비교한다).
 *
 * 추론(thinking)은 고르지 않는다. 채팅은 늘 끈 채로(`CHAT_REASONING`, M1-13 2차 비교).
 */
export const CHAT_MODELS = [
  { id: "google:gemini-3.5-flash", label: "Gemini 3.5 Flash", note: "기본 · 빠르고 저렴" },
  { id: "anthropic:claude-sonnet-5-5", label: "Claude Sonnet 5.5", note: "몰입감 · 비용 약 3배" },
] as const satisfies readonly { id: ModelId; label: string; note: string }[];

export type ChatModelId = (typeof CHAT_MODELS)[number]["id"];

export function isChatModelId(value: unknown): value is ChatModelId {
  return typeof value === "string" && CHAT_MODELS.some((m) => m.id === value);
}

/**
 * 방에 저장된 값 → 이번 답에 쓸 모델. 허용 목록 밖이거나 비어 있으면 undefined(= 기본 모델, 환경 변수).
 * DB 제약이 이미 막지만, 제약이 바뀌거나 빠져도 비싼 모델을 부르지 않게 서버가 한 번 더 거른다.
 */
export function roomChatModel(stored: string | null | undefined): ChatModelId | undefined {
  return isChatModelId(stored) ? stored : undefined;
}

/** 화면에 보일 이름. 허용 목록에 없으면(기본 모델을 환경 변수로 바꾼 경우 등) 모델 이름 그대로 */
export function chatModelLabel(id: string): string {
  const known = CHAT_MODELS.find((m) => m.id === id);
  if (known) return known.label;
  try {
    return parseModelId(id).model;
  } catch {
    return id;
  }
}

export type CurrentChatModel = {
  /** 실제로 부를 모델. 기본 모델 설정이 비어 있으면 null */
  id: string | null;
  label: string;
  /** 방에 고른 값이 없어 기본 모델(환경 변수)을 쓰는지 */
  isDefault: boolean;
};

/** 이 방이 지금 답할 모델(화면 표시용). 고른 값이 없으면 기본 모델 `LLM_CHAT_MODEL` */
export function currentChatModel(
  stored: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): CurrentChatModel {
  const chosen = roomChatModel(stored);
  if (chosen) return { id: chosen, label: chatModelLabel(chosen), isDefault: false };
  try {
    const id = getModelId("chat", env);
    return { id, label: chatModelLabel(id), isDefault: true };
  } catch {
    return { id: null, label: "기본 모델", isDefault: true };
  }
}
