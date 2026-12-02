import { checkReply } from "./reply-checks";

/**
 * 사용자 반응에서 선호 잡기 (M1-16). 순수 함수라 DB·LLM 없이 테스트한다.
 *
 * 재료는 `feedback_events`(DB 함수가 기록): 다시 생성에서 고른 답(pick), 고친 답(edit, 원문과 고친 글),
 * OOC 요청(ooc). 지운 답(delete)·되감기(rewind)는 기록·화면에만 쓰고 선호 계산에는 넣지 않는다
 * — 무엇이 싫었는지(길이? 내용?) 알 수 없어서다.
 *
 * 잡는 선호
 * - 길이(목표 글자 수): 기본 800자에서 시작해 사건마다 조금씩(LENGTH_STEP) 옮긴다.
 *   · 고른 답: 후보의 목표 길이가 충분히 달랐으면(PICK_SPREAD) 고른 답의 목표 길이 쪽으로.
 *     실제 글자 수가 아니라 "준 목표"를 쓰는 까닭: 모델이 늘 목표보다 짧게(길게) 쓰면 실제 길이를 따라가다
 *     목표가 끝없이 줄어든다(늘어난다). 목표가 없던 옛 기록만 실제 글자 수로 본다.
 *   · 고친 답: 고친 뒤 길이가 꽤 달라졌으면(EDIT_RATIO) 그 비율만큼(EDIT_RATIO_CLAMP 안) 지금 목표를 줄이거나 늘린 쪽으로.
 *     짧은 답을 더 짧게 고친 것이 목표를 그 글자 수까지 끌어내리지 않게 비율로 본다
 *   · OOC "짧게/길게/600자": 곱하기·바로 그 값(명시한 부탁이라 크게)
 * - 대사 형식: 고친 답에서 따옴표를 넣었나(quotes) 뺐나(plain) — 형식 감지(format-detect)에 표로 더한다
 * - 지문 말투: 고친 답에서 존댓말 지문이 늘었나(polite) 줄었나(plain)
 */

export type FeedbackKind = "pick" | "edit" | "delete" | "rewind" | "ooc";

export type FeedbackEvent = {
  kind: FeedbackKind;
  role: "user" | "character" | "narrator" | "system" | null;
  beforeText: string | null;
  afterText: string | null;
  detail: Record<string, unknown>;
  createdAt: string;
};

/** 기본 목표 길이(사용자 결정 2026-12-02: 800자 안팎) */
export const DEFAULT_TARGET_CHARS = 800;
export const MIN_TARGET_CHARS = 200;
export const MAX_TARGET_CHARS = 2000;
/** 한 사건이 목표를 옮기는 비율(고른 길이와 목표의 차이 중 이만큼) */
export const LENGTH_STEP = 0.3;
/** 후보 중 가장 긴 것 / 가장 짧은 것이 이 이상이어야 길이로 고른 것으로 본다 */
export const PICK_SPREAD = 1.15;
/** 고친 뒤 / 고치기 전 길이가 이 범위 밖이어야 길이를 고친 것으로 본다 */
export const EDIT_RATIO: readonly [number, number] = [0.85, 1.15];
/** 고친 답 한 번이 나타낼 수 있는 길이 비율의 범위 */
export const EDIT_RATIO_CLAMP: readonly [number, number] = [0.5, 1.5];
/** OOC "짧게"·"길게" 한 번에 곱하는 값 */
export const OOC_SHORTER = 0.75;
export const OOC_LONGER = 1.3;
/** 선호 계산에 쓰는 최근 기록 수 */
export const PREFERENCE_WINDOW = 60;
/**
 * 길이 탐색: 다시 생성한 후보(variant 1, 2, …)마다 목표에 곱하는 값.
 * 짧은 쪽·긴 쪽을 번갈아 보여 주고, 사용자가 고른 길이로 목표를 옮긴다. 첫 답(variant 0)은 목표 그대로.
 */
export const EXPLORE_FACTORS = [0.7, 1.35, 0.85, 1.2] as const;

export type LengthSignal = {
  kind: "pick" | "edit" | "ooc";
  /** 이 사건 뒤의 목표 */
  target: number;
  createdAt: string;
};

export type LearnedPreferences = {
  targetChars: number;
  /** 목표를 움직인 사건(오래된 순) */
  lengthSignals: LengthSignal[];
  /** 고친 답에서 대사 따옴표를 넣은/뺀 횟수 */
  dialogueVotes: { quotes: number; plain: number };
  /** 고친 답에서 존댓말 지문을 늘린/줄인 횟수 */
  narrationVotes: { polite: number; plain: number };
  narration: "plain" | "polite";
  /** 기록 종류별 수(화면용) */
  counts: Record<FeedbackKind, number>;
};

export function clampTarget(n: number): number {
  const v = Math.min(MAX_TARGET_CHARS, Math.max(MIN_TARGET_CHARS, n));
  return Math.round(v / 10) * 10;
}

/** 다시 생성한 후보 번호(variant)에 줄 목표 길이 */
export function explorationTarget(target: number, variant: number): number {
  if (variant <= 0) return clampTarget(target);
  return clampTarget(target * EXPLORE_FACTORS[(variant - 1) % EXPLORE_FACTORS.length]);
}

export type OocLengthRequest =
  { type: "chars"; chars: number } | { type: "shorter" } | { type: "longer" } | null;

/** OOC 글에서 길이 부탁 찾기. "너무 길어"는 짧게, "너무 짧아"는 길게 */
export function classifyOocLength(text: string): OocLengthRequest {
  const t = text.replace(/\s+/g, " ");
  const n = t.match(/(\d{2,4})\s*자/);
  if (n) return { type: "chars", chars: Number(n[1]) };
  // 불평("너무 길어")을 부탁("길게")보다 먼저 본다
  if (/너무 길|길어서|장황/.test(t)) return { type: "shorter" };
  if (/너무 짧|짧아서|짧다/.test(t)) return { type: "longer" };
  if (/짧게|줄여|간단히|간략히/.test(t)) return { type: "shorter" };
  if (/길게|자세히|늘려|풍부하게/.test(t)) return { type: "longer" };
  return null;
}

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** 고른 답이 가리키는 길이: 후보 모두 목표가 있으면 고른 답의 목표, 아니면 실제 글자 수 */
function pickedLength(detail: Record<string, unknown>): number | null {
  const candidates = (Array.isArray(detail.candidates) ? detail.candidates : []).filter(
    (c): c is Record<string, unknown> => !!c && typeof c === "object",
  );
  const targets = candidates.map((c) => num(c.target));
  const useTarget = num(detail.target) !== null && targets.every((t) => t !== null);
  const key = useTarget ? "target" : "chars";
  const chosen = num(detail[key]);
  const lengths = candidates
    .map((c) => num(c[key]))
    .filter((n): n is number => n !== null && n > 0);
  if (chosen === null || lengths.length < 2) return null;
  // 후보 길이가 비슷하면 길이로 고른 게 아니다
  if (Math.max(...lengths) / Math.min(...lengths) < PICK_SPREAD) return null;
  return chosen;
}

const NAMES = { userName: "", charName: "" };

/**
 * 기록을 일어난 순서(오래된 순)로. 한 번의 보내기(begin_turn)가 남긴 고른 답과 OOC는 같은 트랜잭션이라
 * created_at(now())이 같다 — 그때는 seq로 가른다. 고른 답은 앞 답(작은 seq), OOC는 방금 보낸 메시지(큰 seq)라
 * "긴 답을 고르고 → 짧게 해 달라"가 그 순서대로 적용된다(검수에서 거꾸로 적용돼 730이 아니라 820이 됐다).
 */
export function sortFeedback<T extends Pick<FeedbackEvent, "createdAt"> & { seq?: number | null }>(
  events: T[],
): T[] {
  return [...events].sort(
    (a, b) =>
      new Date(a.createdAt).getTime() - new Date(b.createdAt).getTime() ||
      (a.seq ?? 0) - (b.seq ?? 0),
  );
}

/** 기록(오래된 순)에서 선호를 계산한다 */
export function computePreferences(events: FeedbackEvent[]): LearnedPreferences {
  const counts: Record<FeedbackKind, number> = { pick: 0, edit: 0, delete: 0, rewind: 0, ooc: 0 };
  const lengthSignals: LengthSignal[] = [];
  const dialogueVotes = { quotes: 0, plain: 0 };
  const narrationVotes = { polite: 0, plain: 0 };
  let target = DEFAULT_TARGET_CHARS;

  const move = (kind: LengthSignal["kind"], next: number, createdAt: string) => {
    target = clampTarget(next);
    lengthSignals.push({ kind, target, createdAt });
  };

  for (const e of events) {
    counts[e.kind] += 1;
    if (e.kind === "pick") {
      const chars = pickedLength(e.detail);
      if (chars !== null) move("pick", target + LENGTH_STEP * (chars - target), e.createdAt);
    } else if (e.kind === "ooc" && e.afterText) {
      const req = classifyOocLength(e.afterText);
      if (req?.type === "chars") move("ooc", req.chars, e.createdAt);
      else if (req?.type === "shorter") move("ooc", target * OOC_SHORTER, e.createdAt);
      else if (req?.type === "longer") move("ooc", target * OOC_LONGER, e.createdAt);
    } else if (e.kind === "edit" && e.role === "character" && e.beforeText && e.afterText) {
      const before = checkReply(e.beforeText, NAMES);
      const after = checkReply(e.afterText, NAMES);
      const ratio = after.chars / Math.max(1, before.chars);
      if (ratio < EDIT_RATIO[0] || ratio > EDIT_RATIO[1]) {
        const want = target * Math.min(EDIT_RATIO_CLAMP[1], Math.max(EDIT_RATIO_CLAMP[0], ratio));
        move("edit", target + LENGTH_STEP * (want - target), e.createdAt);
      }
      if (before.quotedLines.length === 0 && after.quotedLines.length > 0) dialogueVotes.quotes++;
      else if (before.quotedLines.length > 0 && after.quotedLines.length === 0) {
        dialogueVotes.plain++;
      }
      const politeBefore = before.honorificNarration.length;
      const politeAfter = after.honorificNarration.length;
      if (politeAfter > politeBefore) narrationVotes.polite++;
      else if (politeAfter < politeBefore) narrationVotes.plain++;
    }
  }

  return {
    targetChars: target,
    lengthSignals,
    dialogueVotes,
    narrationVotes,
    narration: narrationVotes.polite > narrationVotes.plain ? "polite" : "plain",
    counts,
  };
}

/** 선호를 끈 사용자 또는 기록이 없는 사용자 */
export const NO_PREFERENCES: LearnedPreferences = computePreferences([]);
