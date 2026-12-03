import { estimateCostUsd } from "@/lib/llm/prices";
import { estimateTokens } from "@/lib/llm/tokens";

/**
 * 프롬프트 검사기(M1-10, F-AD-2). `generation_logs` 한 행을 화면에 보여 줄 모양으로 정리한다.
 * 순수 함수라 서버 액션(`getPromptTrace`)과 단위 테스트가 함께 쓴다.
 *
 * 로그의 `prompt`는 게이트웨이(`promptForLog`)가 남긴 `{ instructions, messages | prompt }`이고,
 * messages는 AI SDK의 ModelMessage(content가 글자 또는 파트 배열)다. 예전 모양이나 모르는 파트가 와도
 * 화면이 깨지지 않게 글자만 골라 내고, 글자가 아닌 파트는 `[이미지]`처럼 이름만 남긴다.
 */

export type TraceMessage = {
  /** system · user · assistant · tool */
  role: string;
  text: string;
};

export type PromptTrace = {
  /** "공급사:모델명" */
  model: string;
  createdAt: string;
  /** 시스템 지시문(작품·캐릭터·페르소나·예시 대화) */
  instructions: string | null;
  /** 모델에 보낸 메시지 순서 그대로(최근 대화 + 끝의 넛지) */
  messages: TraceMessage[];
  inputTokens: number | null;
  outputTokens: number | null;
  /** 입력 중 공급사 캐시에서 읽은 토큰 */
  cachedTokens: number | null;
  /** 조립 단계의 근사치(§8). 실제 입력 토큰과 비교해 계수를 보정할 때 본다 */
  estimatedInputTokens: number;
  ttftMs: number | null;
  totalMs: number | null;
  /** stop · length · aborted · error … */
  finishReason: string | null;
  /** 실패했으면 오류 글(공급사 오류 요약, 키는 담기지 않는다) */
  error: string | null;
  /** 단가표에 없는 모델이면 null */
  estimatedCostUsd: number | null;
  /** 이번 답에 넣은 기억·관계 id(M2-11). 내용은 `memory_items`로 따로 읽는다 */
  injectedMemoryIds: string[];
  injectedEdgeIds: string[];
  /** 검색 단서로 뽑힌 기억 {기억 id: [단서…]} (M2-17) */
  injectedMemoryCues: Record<string, string[]>;
};

/** 이번 답에 쓰인 기억·관계(M2-11). 지금 상태(무효화·대체됐는지)도 함께 */
export type UsedMemory = {
  id: string;
  content: string;
  kind: string;
  importance: number;
  storyTime: string | null;
  status: string;
  locked: boolean;
};
export type UsedEdge = {
  id: string;
  srcName: string;
  dstName: string;
  relation: string;
  description: string | null;
  affinity: number | null;
  status: string;
  locked: boolean;
};
export type UsedMemories = { memories: UsedMemory[]; edges: UsedEdge[] };

/** `memory_items` 결과(jsonb) → UsedMemories. 모양이 틀리면 빈 목록 */
export function parseUsedMemories(raw: unknown): UsedMemories {
  const o = isRecord(raw) ? raw : {};
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter(isRecord) : []);
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    memories: arr(o.memories).map((m) => ({
      id: String(m.id),
      content: String(m.content ?? ""),
      kind: String(m.kind ?? "fact"),
      importance: Number(m.importance) || 3,
      storyTime: str(m.storyTime),
      status: String(m.status ?? "active"),
      locked: m.locked === true,
    })),
    edges: arr(o.edges).map((e) => ({
      id: String(e.id),
      srcName: String(e.srcName ?? "?"),
      dstName: String(e.dstName ?? "?"),
      relation: String(e.relation ?? ""),
      description: str(e.description),
      affinity: typeof e.affinity === "number" ? e.affinity : null,
      status: String(e.status ?? "active"),
      locked: e.locked === true,
    })),
  };
}

/** supabase에서 읽은 generation_logs 행(쓰는 칸만) */
export type GenerationLogRow = {
  model: string;
  prompt: unknown;
  input_tokens: number | null;
  output_tokens: number | null;
  cached_tokens: number | null;
  ttft_ms: number | null;
  total_ms: number | null;
  finish_reason: string | null;
  error: string | null;
  created_at: string;
  injected_memory_ids?: string[] | null;
  injected_edge_ids?: string[] | null;
  injected_memory_cues?: unknown;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** ModelMessage.content(글자 또는 파트 배열) → 글자 */
export function contentToText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return content == null ? "" : JSON.stringify(content);
  return content
    .map((part) => {
      if (!isRecord(part)) return String(part);
      if (part.type === "text" && typeof part.text === "string") return part.text;
      return `[${typeof part.type === "string" ? part.type : "알 수 없는 파트"}]`;
    })
    .join("");
}

/** 로그의 prompt JSON → 지시문 + 메시지 목록 */
export function parseLoggedPrompt(prompt: unknown): {
  instructions: string | null;
  messages: TraceMessage[];
} {
  if (!isRecord(prompt)) {
    return { instructions: null, messages: [{ role: "user", text: contentToText(prompt) }] };
  }
  const instructions =
    typeof prompt.instructions === "string" && prompt.instructions !== ""
      ? prompt.instructions
      : null;
  let messages: TraceMessage[] = [];
  if (Array.isArray(prompt.messages)) {
    messages = prompt.messages.map((m) =>
      isRecord(m)
        ? { role: typeof m.role === "string" ? m.role : "?", text: contentToText(m.content) }
        : { role: "?", text: contentToText(m) },
    );
  } else if (typeof prompt.prompt === "string") {
    messages = [{ role: "user", text: prompt.prompt }];
  }
  return { instructions, messages };
}

export function toPromptTrace(row: GenerationLogRow): PromptTrace {
  const { instructions, messages } = parseLoggedPrompt(row.prompt);
  const estimatedInputTokens =
    estimateTokens(instructions ?? "") + messages.reduce((n, m) => n + estimateTokens(m.text), 0);
  return {
    model: row.model,
    createdAt: row.created_at,
    instructions,
    messages,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    cachedTokens: row.cached_tokens,
    estimatedInputTokens,
    ttftMs: row.ttft_ms,
    totalMs: row.total_ms,
    finishReason: row.finish_reason,
    error: row.error,
    estimatedCostUsd:
      row.input_tokens === null && row.output_tokens === null
        ? null
        : estimateCostUsd(row.model, {
            inputTokens: row.input_tokens,
            outputTokens: row.output_tokens,
            cachedTokens: row.cached_tokens,
          }),
    injectedMemoryIds: row.injected_memory_ids ?? [],
    injectedEdgeIds: row.injected_edge_ids ?? [],
    injectedMemoryCues: parseCueHits(row.injected_memory_cues),
  };
}

/** 로그의 injected_memory_cues(jsonb) → {기억 id: [단서…]}. 모양이 틀린 값은 버린다 */
export function parseCueHits(raw: unknown): Record<string, string[]> {
  if (!isRecord(raw)) return {};
  const out: Record<string, string[]> = {};
  for (const [id, cues] of Object.entries(raw)) {
    if (!Array.isArray(cues)) continue;
    const list = cues.filter((c): c is string => typeof c === "string" && c.trim() !== "");
    if (list.length) out[id] = list;
  }
  return out;
}

/** 프롬프트 전체를 글 하나로(복사용). 역할 머리표를 붙여 순서대로 */
export function traceToText(trace: Pick<PromptTrace, "instructions" | "messages">): string {
  const parts: string[] = [];
  if (trace.instructions) parts.push(`[system]\n${trace.instructions}`);
  for (const m of trace.messages) parts.push(`[${m.role}]\n${m.text}`);
  return parts.join("\n\n");
}
