import { buildChatPrompt, type BuiltPrompt, type PromptMessage } from "@/lib/chat/prompt-builder";
import { parseModelId, type ModelId } from "@/lib/llm/config";
import { estimateCostUsd, MODEL_PRICES, type ModelPrice } from "@/lib/llm/prices";

import type { CompareScenario } from "./scenarios";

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

/** 기본 후보 5종(2026-12-01 사용자 결정: DeepSeek 빼고 Claude Sonnet·GPT 추가) */
export const DEFAULT_COMPARE_MODELS: ModelId[] = [
  "google:gemini-3.5-flash-lite",
  "google:gemini-3.5-flash",
  "anthropic:claude-haiku-5-5",
  "anthropic:claude-sonnet-5-5",
  "openai:gpt-6-luna",
];

/**
 * 비교할 때의 추론(thinking) 정도. 롤플레이 답에는 긴 추론이 필요 없고, 추론 토큰이 답 길이 한도(600)를
 * 먹어 답이 잘리거나 첫 글자가 늦어진다. 모든 후보에 똑같이 "none"(끌 수 없는 모델은 가장 낮게)을 준다.
 * 비교로 고른 모델을 채팅에 쓸 때도 같은 값을 쓴다(docs/decisions/ 기록 참고).
 */
export const COMPARE_REASONING = "none" as const;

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
export function parseCompareModels(raw: string | undefined | null): ModelId[] {
  const items = (raw ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (items.length === 0) return [...DEFAULT_COMPARE_MODELS];
  const ids = items.map((s) => parseModelId(s).id);
  if (new Set(ids).size !== ids.length) {
    throw new CompareConfigError("LLM_COMPARE_MODELS에 같은 모델이 두 번 들어 있습니다.");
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
    const reply = byTurn.get(t.turn)?.trim();
    if (reply) history.push({ seq: ++seq, role: "character", characterId: charId, content: reply });
  }
  return history;
}

/** 채팅과 같은 프롬프트 조립(buildChatPrompt). history는 이번 사용자 대사까지 포함 */
export function buildComparePrompt(
  scenario: CompareScenario,
  history: PromptMessage[],
  historyBudget?: number,
): BuiltPrompt {
  return buildChatPrompt({
    story: scenario.story,
    speaker: scenario.character,
    user: scenario.user,
    history,
    historyBudget,
  });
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
    const costs = mine.map((r) =>
      estimateCostUsd(
        model,
        { inputTokens: r.inputTokens, outputTokens: r.outputTokens, cachedTokens: r.cachedTokens },
        prices,
      ),
    );
    const costUsd = prices[model]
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
