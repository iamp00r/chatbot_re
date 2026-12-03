import {
  buildChatPrompt,
  CHAT_REASONING,
  CURRENT_PROMPT_VERSION,
  PROMPT_VERSIONS,
  type PromptVersion,
  type BuiltPrompt,
  type PromptMessage,
} from "@/lib/chat/prompt-builder";
import {
  summarizeReplyChecks,
  type ReplyCheckContext,
  type RunCheckSummary,
} from "@/lib/chat/reply-checks";
import { splitReplyState } from "@/lib/chat/reply-state";
import { parseModelId, type ModelId } from "@/lib/llm/config";
import {
  CURRENT_MEMORY_FORMAT,
  formatMemoryBlock,
  MEMORY_FORMATS,
  retrieveMemories,
  type MemoryFormat,
} from "@/lib/memory/retrieve";
import { estimateCostUsd, MODEL_PRICES, type ModelPrice } from "@/lib/llm/prices";

import { DEMO_SCENARIO, MEMORY_SCENARIO, type CompareScenario } from "./scenarios";

/**
 * 모델 블라인드 비교(M1-13)의 순수 로직. DB·LLM 없이 테스트한다.
 * - 후보 목록 읽기(환경 변수), 이름표(A/B/C…) 섞기
 * - 후보마다 따로 이어지는 대화로 프롬프트 만들기(채팅과 같은 buildChatPrompt)
 * - 결과 집계(점수 평균, 첫 토큰·전체 시간, 토큰, 예상 비용)
 */

export const COMPARE_LABELS = ["A", "B", "C", "D", "E", "F"] as const;
export type CompareLabel = (typeof COMPARE_LABELS)[number];

export const MIN_COMPARE_MODELS = 2;
export const MAX_COMPARE_MODELS = COMPARE_LABELS.length;

/**
 * 후보 하나 = `"공급사:모델명[#추론정도][@프롬프트버전][~축=값…]"`
 * (예: `google:gemini-3.5-flash#medium`, `anthropic:claude-sonnet-5-5@v0`).
 * - `#` 뒤가 없으면 채팅과 같은 추론 정도(CHAT_REASONING). 같은 모델을 추론만 다르게 나란히 비교할 수 있다(M1-13)
 * - `@` 뒤가 없으면 지금 채팅이 쓰는 프롬프트(CURRENT_PROMPT_VERSION). 프롬프트 버전끼리 비교할 수 있다(M1-14)
 * - `~` 뒤는 다시 생성 탐색 축(M1-17): `~pace=stay|advance`, `~dialogue=description|dialogue`, `~temp=0.7~1.3`.
 *   넛지로 바꾸는 축이 실제로 답을 바꾸는지 기본값과 나란히 블라인드로 본다(예: `google:gemini-3.5-flash~pace=advance`)
 * - `~mem=yaml|prose|none`(M2 묶음 B): 기억 블록 모양. 후보 중 하나라도 `~mem=`이 있으면 기억 시나리오로 비교한다
 */
export type CompareCandidate = string;

export const COMPARE_REASONING_LEVELS = ["none", "minimal", "low", "medium", "high"] as const;
export type CompareReasoning = (typeof COMPARE_REASONING_LEVELS)[number];

/** 비교할 때의 기본 추론 정도: 실제 채팅과 같은 값 */
export const COMPARE_REASONING: CompareReasoning = CHAT_REASONING;

/**
 * 기본 후보 4종 — 채팅 모델 2개(M1-15) × 프롬프트 v2(상태창 없음)/v3(상태창, M2-19), 추론은 채팅과 같이 끔.
 * M1-14 비교는 v0/v1이었다(v1 채택). M1-16 검수 뒤 v1/v2, M2 묶음 C2에서 v2/v3로 바꿈.
 * 지난 후보: 1차(모델 5종) gemini-3.5-flash-lite, gemini-3.5-flash, claude-haiku-5-5, claude-sonnet-5-5, gpt-6-luna,
 * 2차(추론 실효성) gemini-3.5-flash·claude-sonnet-5-5 × 추론 none/medium.
 */
export const DEFAULT_COMPARE_MODELS: CompareCandidate[] = [
  "google:gemini-3.5-flash@v2",
  "google:gemini-3.5-flash@v3",
  "anthropic:claude-sonnet-5-5@v2",
  "anthropic:claude-sonnet-5-5@v3",
];

/** 후보의 탐색 축 값(M1-17). 넛지 축은 단계(-1·1), 랜덤 정도는 그 값 */
export type CandidateStyle = {
  pace?: -1 | 1;
  dialogue?: -1 | 1;
  temperature?: number;
  /** 기억 블록 모양(M2 묶음 B). none = 기억·줄거리 없이 */
  memory?: MemoryFormat | "none";
};

const MEMORY_STYLE_VALUES = [...MEMORY_FORMATS, "none"] as const;

const STYLE_VALUES = {
  pace: { stay: -1, advance: 1 },
  dialogue: { description: -1, dialogue: 1 },
} as const;

function parseStyle(candidate: string, parts: string[]): { style: CandidateStyle; suffix: string } {
  const style: CandidateStyle = {};
  const out: string[] = [];
  for (const raw of parts) {
    const [key, value, ...rest] = raw.trim().split("=");
    const v = value?.trim() ?? "";
    if (rest.length > 0 || !v) {
      throw new CompareConfigError(`후보 "${candidate}"의 "~${raw}"는 "~축=값" 형식이어야 합니다.`);
    }
    if (key === "pace" || key === "dialogue") {
      const table: Record<string, -1 | 1> = STYLE_VALUES[key];
      if (!(v in table) || key in style) {
        throw new CompareConfigError(
          `후보 "${candidate}"의 ${key}는 ${Object.keys(table).join(", ")} 중 하나를 한 번만 적습니다.`,
        );
      }
      style[key] = table[v];
      out.push(`${key}=${v}`);
    } else if (key === "temp") {
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0.5 || n > 1.5 || "temperature" in style) {
        throw new CompareConfigError(`후보 "${candidate}"의 temp는 0.5~1.5 사이 숫자 하나입니다.`);
      }
      style.temperature = n;
      out.push(`temp=${n}`);
    } else if (key === "mem") {
      if (!(MEMORY_STYLE_VALUES as readonly string[]).includes(v) || "memory" in style) {
        throw new CompareConfigError(
          `후보 "${candidate}"의 mem은 ${MEMORY_STYLE_VALUES.join(", ")} 중 하나를 한 번만 적습니다.`,
        );
      }
      style.memory = v as CandidateStyle["memory"];
      out.push(`mem=${v}`);
    } else {
      throw new CompareConfigError(
        `후보 "${candidate}"의 축은 pace, dialogue, temp, mem 중 하나여야 합니다.`,
      );
    }
  }
  return { style, suffix: out.map((x) => `~${x}`).join("") };
}

/** 후보 문자열 → 부를 모델, 추론 정도, 프롬프트 버전, 탐색 축. 형식이 틀리면 오류 */
export function parseCandidate(candidate: string): {
  candidate: CompareCandidate;
  modelId: ModelId;
  reasoning: CompareReasoning;
  /** 후보에 추론 정도를 적었는가(화면 표시용) */
  explicit: boolean;
  promptVersion: PromptVersion;
  style: CandidateStyle;
} {
  const [main, ...styleParts] = candidate.trim().split("~");
  const { style, suffix: styleSuffix } = parseStyle(candidate, styleParts);
  const [base, version, ...more] = main.split("@");
  if (more.length > 0) throw new CompareConfigError(`후보 "${candidate}"에 @이 두 번 있습니다.`);
  let promptVersion: PromptVersion = CURRENT_PROMPT_VERSION;
  let suffix = "";
  if (version !== undefined) {
    const v = version.trim();
    if (!(PROMPT_VERSIONS as readonly string[]).includes(v)) {
      throw new CompareConfigError(
        `후보 "${candidate}"의 프롬프트 버전은 ${PROMPT_VERSIONS.join(", ")} 중 하나여야 합니다.`,
      );
    }
    promptVersion = v as PromptVersion;
    suffix = `@${v}`;
  }

  const [model, level, ...rest] = base.split("#");
  if (rest.length > 0) throw new CompareConfigError(`후보 "${candidate}"에 #이 두 번 있습니다.`);
  const modelId = parseModelId(model).id;
  if (level === undefined) {
    return {
      candidate: `${modelId}${suffix}${styleSuffix}`,
      modelId,
      reasoning: COMPARE_REASONING,
      explicit: false,
      promptVersion,
      style,
    };
  }
  const reasoning = level.trim() as CompareReasoning;
  if (!COMPARE_REASONING_LEVELS.includes(reasoning)) {
    throw new CompareConfigError(
      `후보 "${candidate}"의 추론 정도는 ${COMPARE_REASONING_LEVELS.join(", ")} 중 하나여야 합니다.`,
    );
  }
  return {
    candidate: `${modelId}#${reasoning}${suffix}${styleSuffix}`,
    modelId,
    reasoning,
    explicit: true,
    promptVersion,
    style,
  };
}

/** 화면에 보일 후보 이름: `google:gemini-3.5-flash · 추론 medium · 프롬프트 v0 · pace=advance` */
export function candidateName(candidate: string): string {
  const [main, ...styles] = candidate.split("~");
  const [base, version] = main.split("@");
  const [model, level] = base.split("#");
  return [model, level && `추론 ${level}`, version && `프롬프트 ${version}`, ...styles]
    .filter(Boolean)
    .join(" · ");
}

/**
 * 추론을 켠 후보의 출력 상한 여유. 추론 토큰도 출력 상한(maxOutputTokens)에 포함되는 공급사가 있어,
 * 상한을 그대로 두면 추론을 켠 쪽만 답이 잘려 불리해진다.
 */
export const REASONING_OUTPUT_HEADROOM = 8192;

/** 점수 항목(블라인드). 비용은 점수가 아니라 토큰 기록으로 계산해 결과에서 보여 준다 */
export const SCORE_FIELDS = [
  { key: "score_character", label: "캐릭터 유지", hint: "말투·성격·설정을 지키나" },
  { key: "score_length", label: "길이", hint: "너무 길거나 짧지 않나" },
  { key: "score_immersion", label: "몰입감", hint: "묘사·재미·자연스러운 한국어" },
  { key: "score_speed", label: "속도", hint: "첫 글자·전체 시간이 답답하지 않나" },
] as const;
export type ScoreKey = (typeof SCORE_FIELDS)[number]["key"];

export class CompareConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CompareConfigError";
  }
}

/** `LLM_COMPARE_MODELS`(쉼표로 구분) → 후보 목록. 비면 기본 후보. 형식·개수·중복을 검사한다 */
export function parseCompareModels(raw: string | undefined | null): CompareCandidate[] {
  const items = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  const source = items.length === 0 ? DEFAULT_COMPARE_MODELS : items;
  const ids = source.map((s) => parseCandidate(s).candidate);
  if (new Set(ids).size !== ids.length) {
    throw new CompareConfigError("LLM_COMPARE_MODELS에 같은 후보가 두 번 들어 있습니다.");
  }
  if (ids.length < MIN_COMPARE_MODELS || ids.length > MAX_COMPARE_MODELS) {
    throw new CompareConfigError(
      `LLM_COMPARE_MODELS는 ${MIN_COMPARE_MODELS}~${MAX_COMPARE_MODELS}개여야 합니다(지금 ${ids.length}개).`,
    );
  }
  return ids;
}

/** 피셔–예이츠 섞기. 섞은 순서가 곧 이름표 순서(첫째가 A) */
export function shuffle<T>(items: readonly T[], random: () => number = Math.random): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export function labelOf(index: number): CompareLabel {
  const label = COMPARE_LABELS[index];
  if (!label) throw new CompareConfigError(`이름표는 ${MAX_COMPARE_MODELS}개까지입니다.`);
  return label;
}

export type CompareTurn = { turn: number; userContent: string };
export type CompareReplyText = { turn: number; label: string; content: string };

/**
 * 한 후보(label)의 대화 기록: 인트로 → (턴마다) 사용자 대사 → 그 후보의 답.
 * 후보마다 자기 답으로 이어지므로 대화가 서로 갈라진다(실제 채팅과 같은 조건).
 * 답이 비었으면(오류) 그 답은 빼고 사용자 대사만 남긴다.
 */
export function buildLabelHistory(
  scenario: CompareScenario,
  turns: CompareTurn[],
  replies: CompareReplyText[],
  label: string,
): PromptMessage[] {
  const charId = scenario.character.id;
  const history: PromptMessage[] = [];
  let seq = 0;
  for (const line of scenario.intro) {
    history.push({
      seq: ++seq,
      role: line.role,
      characterId: line.role === "character" ? charId : null,
      content: line.content,
    });
  }
  const byTurn = new Map(replies.filter((r) => r.label === label).map((r) => [r.turn, r.content]));
  for (const t of [...turns].sort((a, b) => a.turn - b.turn)) {
    history.push({ seq: ++seq, role: "user", characterId: null, content: t.userContent });
    // 답은 모델이 보낸 글 그대로 저장돼 있다 → 채팅처럼 상태창(M2-19)을 떼어 그 답의 상태로
    const { state, body } = splitReplyState(byTurn.get(t.turn) ?? "");
    if (body)
      history.push({ seq: ++seq, role: "character", characterId: charId, content: body, state });
  }
  return history;
}

/** 채팅과 같은 프롬프트 조립(buildChatPrompt). history는 이번 사용자 대사까지 포함 */
export function buildComparePrompt(
  scenario: CompareScenario,
  history: PromptMessage[],
  {
    historyBudget,
    promptVersion,
    style,
  }: { historyBudget?: number; promptVersion?: PromptVersion; style?: CandidateStyle } = {},
): BuiltPrompt {
  // 축 넛지가 없으면 preferences를 넘기지 않는다(M1-14·16 비교와 같은 프롬프트)
  const nudged = style && (style.pace !== undefined || style.dialogue !== undefined);
  return buildChatPrompt({
    story: scenario.story,
    speaker: scenario.character,
    user: scenario.user,
    history,
    historyBudget,
    promptVersion,
    ...(nudged ? { preferences: { pace: style.pace, dialogue: style.dialogue } } : {}),
    ...compareMemory(scenario, history, style?.memory),
  });
}

/**
 * 기억 시나리오면 채팅과 같은 검색(retrieveMemories)으로 고르고 후보의 모양으로 넣는다(M2 묶음 B).
 * 기억이 없는 시나리오나 `~mem=none`이면 아무것도 넣지 않는다.
 */
function compareMemory(
  scenario: CompareScenario,
  history: PromptMessage[],
  format: CandidateStyle["memory"],
): { memory?: { summary: string; block: string | null } } {
  const source = scenario.memory;
  if (!source || format === "none") return {};
  const lastUser = [...history].reverse().find((m) => m.role === "user");
  const retrieval = retrieveMemories({
    source,
    recentTexts: history.map((m) => m.content),
    userInput: lastUser?.content ?? "",
    // 시나리오 기억의 근거 seq(최대 77) 뒤에서 이어지는 대화
    currentSeq: 80 + history.length,
  });
  return {
    memory: {
      summary: source.summary,
      block: formatMemoryBlock(
        retrieval,
        source,
        scenario.character.name,
        format ?? CURRENT_MEMORY_FORMAT,
      ),
    },
  };
}

/** 후보 중 하나라도 `~mem=`이 있으면 기억 시나리오, 아니면 기본 시나리오(M1-13) */
export function scenarioForCandidates(candidates: string[]): CompareScenario {
  return candidates.some((c) => parseCandidate(c).style.memory !== undefined)
    ? MEMORY_SCENARIO
    : DEMO_SCENARIO;
}

// ─────────────────────────── 결과 집계 ───────────────────────────

export type CompareReplyRow = {
  turn: number;
  label: string;
  model: string;
  content: string;
  error: string | null;
  ttftMs: number | null;
  totalMs: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
} & Record<ScoreKey, number | null>;

export type LabelSummary = {
  label: string;
  model: string;
  replies: number;
  errors: number;
  /** 항목별 평균(점수를 매긴 답만). 하나도 없으면 null */
  scores: Record<ScoreKey, number | null>;
  /** 네 항목 평균의 평균 */
  overall: number | null;
  avgTtftMs: number | null;
  avgTotalMs: number | null;
  avgOutputTokens: number | null;
  inputTokens: number;
  outputTokens: number;
  /** 단가표에 없는 모델이면 null */
  costUsd: number | null;
};

function mean(values: (number | null | undefined)[]): number | null {
  const nums = values.filter((v): v is number => typeof v === "number");
  if (nums.length === 0) return null;
  return nums.reduce((a, b) => a + b, 0) / nums.length;
}

function round(value: number | null, digits: number): number | null {
  if (value === null) return null;
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

/** 이름표 순서(models[0] = A)대로 후보별 결과. 전체 평균이 높은 순 정렬은 화면이 한다 */
export function summarize(
  models: string[],
  rows: CompareReplyRow[],
  prices: Partial<Record<string, ModelPrice>> = MODEL_PRICES,
): LabelSummary[] {
  return models.map((model, i) => {
    const label = labelOf(i);
    const mine = rows.filter((r) => r.label === label);
    const ok = mine.filter((r) => !r.error);
    const scores = Object.fromEntries(
      SCORE_FIELDS.map((f) => [f.key, round(mean(mine.map((r) => r[f.key])), 2)]),
    ) as Record<ScoreKey, number | null>;
    // 단가는 모델 이름으로(#추론·@프롬프트 버전은 뗀다)
    const priceKey = model.split(/[#@]/)[0];
    const costs = mine.map((r) =>
      estimateCostUsd(
        priceKey,
        { inputTokens: r.inputTokens, outputTokens: r.outputTokens, cachedTokens: r.cachedTokens },
        prices,
      ),
    );
    const costUsd = prices[priceKey]
      ? Math.round(costs.reduce((a: number, c) => a + (c ?? 0), 0) * 1e10) / 1e10
      : null;
    return {
      label,
      model,
      replies: mine.length,
      errors: mine.length - ok.length,
      scores,
      overall: round(mean(Object.values(scores)), 2),
      avgTtftMs: round(mean(ok.map((r) => r.ttftMs)), 0),
      avgTotalMs: round(mean(ok.map((r) => r.totalMs)), 0),
      avgOutputTokens: round(mean(ok.map((r) => r.outputTokens)), 0),
      inputTokens: mine.reduce((a, r) => a + (r.inputTokens ?? 0), 0),
      outputTokens: mine.reduce((a, r) => a + (r.outputTokens ?? 0), 0),
      costUsd,
    };
  });
}

export type LabelChecks = { label: string; model: string; checks: RunCheckSummary };

/**
 * 후보마다 답 자동 검사(M1-14): 대사 따옴표, 존댓말 지문, 대사 도용 의심, 반복 표현, 길이.
 * 점수(사람)와 따로 보여 준다. 지난 비교도 같은 코드로 다시 재므로 프롬프트를 고치기 전·후를 비교할 수 있다.
 */
export function summarizeChecks(
  models: string[],
  rows: Pick<CompareReplyRow, "turn" | "label" | "content" | "error">[],
  ctx: ReplyCheckContext,
): LabelChecks[] {
  return models.map((model, i) => {
    const label = labelOf(i);
    const mine = rows
      .filter((r) => r.label === label && !r.error)
      .sort((a, b) => a.turn - b.turn)
      // 상태창(M2-19) 블록은 빼고 본문만 잰다(v2와 길이·형식을 같은 기준으로)
      .map((r) => ({ turn: r.turn, content: splitReplyState(r.content).body }));
    return { label, model, checks: summarizeReplyChecks(mine, ctx) };
  });
}
