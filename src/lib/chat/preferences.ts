import {
  DEFAULT_STYLE,
  exploreStyle,
  levelOf,
  STYLE_AXES,
  STYLE_AXIS_SCOPE,
  type AxisScope,
  type ReplyStyle,
  type StyleAxis,
  type StyleValues,
} from "./explore";
import { checkReply } from "./reply-checks";

/**
 * 사용자 반응에서 선호 잡기 (M1-16). 순수 함수라 DB·LLM 없이 테스트한다.
 *
 * 재료는 `feedback_events`(DB 함수가 기록): 다시 생성에서 고른 답(pick), 고친 답(edit, 원문과 고친 글),
 * OOC 요청(ooc). 지운 답(delete)·되감기(rewind)는 기록·화면에만 쓰고 선호 계산에는 넣지 않는다
 * — 무엇이 싫었는지(길이? 내용?) 알 수 없어서다.
 *
 * 잡는 선호
 * - 길이(목표 글자 수) = 직접 요청으로 옮긴 목표 × 고른 답 보정
 *   · 직접 요청(OOC·고친 답): 기본 800자에서 시작해 사건마다 옮긴다(아래)
 *   · 고른 답 보정(M1-17 검수): 고를 때마다 ln(고른 답의 목표 ÷ 그때 후보 목표의 평균)을 모아 평균 낸 값의 exp.
 *     후보 길이가 충분히 달랐을 때만(PICK_SPREAD). 실제 글자 수가 아니라 "준 목표"를 쓰는 까닭: 모델이 늘 목표보다
 *     짧게 쓰면 실제 길이를 따라가다 목표가 끝없이 준다. 목표가 없던 옛 기록만 실제 글자 수로 본다
 *   · 고친 답: 고친 뒤 길이가 꽤 달라졌으면(EDIT_RATIO) 그 비율만큼(EDIT_RATIO_CLAMP 안) 지금 목표를 줄이거나 늘린 쪽으로.
 *     짧은 답을 더 짧게 고친 것이 목표를 그 글자 수까지 끌어내리지 않게 비율로 본다
 *   · OOC "짧게/길게/600자": 곱하기·바로 그 값(명시한 부탁이라 크게)
 * - 대사 형식: 고친 답에서 따옴표를 넣었나(quotes) 뺐나(plain) — 형식 감지(format-detect)에 표로 더한다
 * - 지문 말투: 고친 답에서 존댓말 지문이 늘었나(polite) 줄었나(plain)
 * - 전개 속도·묘사/대사 비율(M1-17, `explore.ts`): 고를 때마다 "고른 답의 단계 − 그때 후보 단계의 평균"을 모아 평균.
 *   다시 생성 후보는 세 특성을 동시에 무작위로 바꾸므로 한 번으로는 이유를 모르지만, 상관없는 특성은 +와 −가 상쇄되고
 *   원하는 특성만 쌓인다. 범위는 STYLE_AXIS_SCOPE(전개·대사는 그 방의 최근 고른 답 ROOM_STYLE_WINDOW개)
 * - 평균은 PICK_PRIOR(2)만큼 "0"을 미리 넣고 낸다 — 한 번 고른 것으로는 넛지 단계(±0.5)가 바뀌지 않고, 같은 쪽을
 *   두 번(강한 신호) 골라야 바뀐다. 우연에 흔들리지 않게
 * - 고른 답의 무게(M1-17 검수, 스캐터랩 블로그 "다시 생성 1~2번은 호기심이 섞인 약한 신호, 3번 이상이 강한 신호"):
 *   그 자리에서 만든 답이 3개 이상이면 1, 2개면 PICK_WEAK_WEIGHT(0.5)
 * - 좋아요(M1-18): 좋아요한 답의 특성을 그대로 표로(전개·대사는 그 답의 단계 자체, 길이는 ln(그 답의 길이 배율)),
 *   무게 LIKE_WEIGHT(4) — 한 번이면 넛지 단계가 바뀐다(1 × 4 ÷ (4 + 2) = 0.67). 취소하면 기록이 지워져 원래대로.
 *   고른 답과 달리 "후보 평균과의 차이"가 아니다: 좋아요는 "이 답이 좋다"는 직접 신호라 후보가 하나뿐인 첫 답에도 쓴다
 * - 고른 답 보정만으로는 목표 길이를 PICK_MAX_TARGET(1,400자) 위로 올리지 않는다 — 고른 답은 길이와 무관하게 긴 쪽으로
 *   치우친다(같은 블로그). 더 길게는 OOC·고친 답으로
 */

export type FeedbackKind = "pick" | "edit" | "delete" | "rewind" | "ooc" | "like";

export type FeedbackEvent = {
  /** 방마다 배우는 축(STYLE_AXIS_SCOPE "room")에 쓴다 */
  roomId?: string | null;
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
/** 고친 답 한 번이 목표를 옮기는 비율(원하는 길이와 목표의 차이 중 이만큼) */
export const LENGTH_STEP = 0.3;
/** 고른 답 평균에 미리 넣는 "0"의 무게(강한 신호 몇 번어치). 클수록 천천히 배운다 */
export const PICK_PRIOR = 2;
/** 좋아요 한 번의 무게(고른 답 강한 신호 4번어치) */
export const LIKE_WEIGHT = 4;
/** 고른 답 보정 배율의 범위 */
export const PICK_FACTOR_RANGE: readonly [number, number] = [0.6, 1.6];
/** 후보 중 가장 긴 것 / 가장 짧은 것이 이 이상이어야 길이로 고른 것으로 본다 */
export const PICK_SPREAD = 1.15;
/** 그 자리에서 만든 답(지운 것 포함)이 이 수 이상이면 강한 신호(무게 1) */
export const STRONG_PICK_ANSWERS = 3;
/** 약한 신호(답 2개에서 고름)의 무게 */
export const PICK_WEAK_WEIGHT = 0.5;
/** 고른 답만으로 올릴 수 있는 목표 길이의 위 끝 */
export const PICK_MAX_TARGET = 1400;
/** 방마다 배우는 특성에 쓰는 그 방의 최근 고른 답 수 */
export const ROOM_STYLE_WINDOW = 10;
/** 고친 뒤 / 고치기 전 길이가 이 범위 밖이어야 길이를 고친 것으로 본다 */
export const EDIT_RATIO: readonly [number, number] = [0.85, 1.15];
/** 고친 답 한 번이 나타낼 수 있는 길이 비율의 범위 */
export const EDIT_RATIO_CLAMP: readonly [number, number] = [0.5, 1.5];
/** OOC "짧게"·"길게" 한 번에 곱하는 값 */
export const OOC_SHORTER = 0.75;
export const OOC_LONGER = 1.3;
/** 선호 계산에 쓰는 최근 기록 수 */
export const PREFERENCE_WINDOW = 60;

export type LengthSignal = {
  kind: "edit" | "ooc";
  /** 이 사건 뒤의 목표 */
  target: number;
  createdAt: string;
};

export type LearnedPreferences = {
  /** 이번 답의 목표 길이 = explicitTarget × pickLength.factor (범위·상한 적용) */
  targetChars: number;
  /** 직접 요청(OOC·고친 답)으로 옮긴 목표 */
  explicitTarget: number;
  /** 고른 답·좋아요 보정(M1-17·18): 배율과 쓰인 기록 수 */
  pickLength: { factor: number; picks: number };
  /** 전개 속도·묘사/대사 비율(M1-17, -1~1) */
  style: StyleValues;
  /** 특성마다 쓰인 고른 답·좋아요 수 */
  stylePicks: Record<StyleAxis, number>;
  /** 목표를 움직인 직접 요청(오래된 순) */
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

function obj(v: unknown): Record<string, unknown> | null {
  return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

function candidatesOf(detail: Record<string, unknown>): Record<string, unknown>[] {
  return (Array.isArray(detail.candidates) ? detail.candidates : [])
    .map(obj)
    .filter((c): c is Record<string, unknown> => c !== null);
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / xs.length;

/**
 * 고른 답의 길이 신호: ln(고른 답 ÷ 후보 평균). 후보 모두 목표가 있으면 목표, 아니면 실제 글자 수.
 * 후보 길이가 비슷하면(PICK_SPREAD 안) 길이로 고른 게 아니라 null
 */
export function pickLengthSignal(detail: Record<string, unknown>): number | null {
  const candidates = candidatesOf(detail);
  const useTarget = num(detail.target) !== null && candidates.every((c) => num(c.target) !== null);
  const key = useTarget ? "target" : "chars";
  const chosen = num(detail[key]);
  const lengths = candidates
    .map((c) => num(c[key]))
    .filter((n): n is number => n !== null && n > 0);
  if (chosen === null || chosen <= 0 || lengths.length < 2) return null;
  if (Math.max(...lengths) / Math.min(...lengths) < PICK_SPREAD) return null;
  return Math.log(chosen / mean(lengths));
}

/**
 * 고른 답의 특성 신호: 고른 답의 단계 − 후보 단계의 평균(-2~2). 후보 모두 값이 있고 단계가 서로 달랐을 때만.
 * 값이 없는 옛 기록(M1-16)은 null
 */
export function pickAxisSignal(detail: Record<string, unknown>, axis: StyleAxis): number | null {
  const chosen = num(obj(detail.style)?.[axis]);
  const values = candidatesOf(detail).map((c) => num(obj(c.style)?.[axis]));
  if (chosen === null || values.length < 2 || values.some((v) => v === null)) return null;
  const levels = (values as number[]).map(levelOf);
  if (levels.every((l) => l === levels[0])) return null;
  return levelOf(chosen) - mean(levels);
}

/**
 * 좋아요한 답의 길이 신호(M1-18): ln(그 답의 길이 배율). 배율이 없는 답(M1-17 전)은 후보가 여럿이면
 * ln(그 답 ÷ 후보 평균), 아니면 null(기준을 모름)
 */
export function likeLengthSignal(detail: Record<string, unknown>): number | null {
  const factor = num(obj(detail.style)?.lengthFactor);
  if (factor !== null && factor > 0) return Math.log(factor);
  return pickLengthSignal(detail);
}

/** 좋아요한 답의 특성 신호(M1-18): 그 답의 단계 자체(-1·0·1). 값이 없는 옛 답은 null */
export function likeAxisSignal(detail: Record<string, unknown>, axis: StyleAxis): number | null {
  const v = num(obj(detail.style)?.[axis]);
  return v === null ? null : levelOf(v);
}

/**
 * 고른 답의 무게: 그 자리에서 만든 답 수(지운 후보도 번호는 남으므로 가장 큰 variant + 1)가
 * STRONG_PICK_ANSWERS 이상이면 1, 아니면 PICK_WEAK_WEIGHT
 */
export function pickWeight(detail: Record<string, unknown>): number {
  const candidates = candidatesOf(detail);
  const variants = candidates.map((c) => num(c.variant)).filter((n): n is number => n !== null);
  const made = Math.max(candidates.length, variants.length ? Math.max(...variants) + 1 : 0);
  return made >= STRONG_PICK_ANSWERS ? 1 : PICK_WEAK_WEIGHT;
}

/** 무게 있는 평균에 "0"을 PICK_PRIOR만큼 미리 넣은 값 */
class Shrunk {
  sum = 0;
  weight = 0;
  picks = 0;
  add(value: number, w: number) {
    this.sum += w * value;
    this.weight += w;
    this.picks += 1;
  }
  get value() {
    return this.sum / (this.weight + PICK_PRIOR);
  }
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

/**
 * 기록(오래된 순)에서 선호를 계산한다.
 * - events: 모든 방의 최근 기록(길이·형식·말투와 STYLE_AXIS_SCOPE "user"인 축)
 * - room: 이번 방과 그 방의 최근 고른 답(STYLE_AXIS_SCOPE "room"인 축). 없으면 그 축은 기본값
 */
export function computePreferences(
  events: FeedbackEvent[],
  room?: { id: string; events: FeedbackEvent[] },
  /** 특성마다 배우는 범위. 테스트에서만 바꾼다(운영은 STYLE_AXIS_SCOPE) */
  scopes: Record<StyleAxis, AxisScope> = STYLE_AXIS_SCOPE,
): LearnedPreferences {
  const counts: Record<FeedbackKind, number> = {
    pick: 0,
    edit: 0,
    delete: 0,
    rewind: 0,
    ooc: 0,
    like: 0,
  };
  const lengthSignals: LengthSignal[] = [];
  const dialogueVotes = { quotes: 0, plain: 0 };
  const narrationVotes = { polite: 0, plain: 0 };
  let target = DEFAULT_TARGET_CHARS;
  const pickLength = new Shrunk();
  const axes = Object.fromEntries(STYLE_AXES.map((a) => [a, new Shrunk()])) as Record<
    StyleAxis,
    Shrunk
  >;

  const move = (kind: LengthSignal["kind"], next: number, createdAt: string) => {
    target = clampTarget(next);
    lengthSignals.push({ kind, target, createdAt });
  };
  const learnAxes = (e: FeedbackEvent, scope: "user" | "room") => {
    const like = e.kind === "like";
    for (const axis of STYLE_AXES) {
      if (scopes[axis] !== scope) continue;
      const d = like ? likeAxisSignal(e.detail, axis) : pickAxisSignal(e.detail, axis);
      if (d !== null) axes[axis].add(d, like ? LIKE_WEIGHT : pickWeight(e.detail));
    }
  };

  for (const e of events) {
    counts[e.kind] += 1;
    if (e.kind === "pick") {
      const r = pickLengthSignal(e.detail);
      if (r !== null) pickLength.add(r, pickWeight(e.detail));
      learnAxes(e, "user");
    } else if (e.kind === "like") {
      const r = likeLengthSignal(e.detail);
      if (r !== null) pickLength.add(r, LIKE_WEIGHT);
      learnAxes(e, "user");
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

  // 방마다 배우는 특성: 그 방의 고른 답·좋아요만으로
  for (const e of room?.events ?? []) {
    if ((e.kind === "pick" || e.kind === "like") && (e.roomId ?? room?.id) === room?.id) {
      learnAxes(e, "room");
    }
  }

  // 길이 = 직접 요청 목표 × 고른 답 보정. 보정으로는 PICK_MAX_TARGET 위로 올리지 않는다(이미 위면 그대로)
  const [fLo, fHi] = PICK_FACTOR_RANGE;
  const factor = Math.round(Math.min(fHi, Math.max(fLo, Math.exp(pickLength.value))) * 100) / 100;
  let finalTarget = target * factor;
  if (factor > 1) finalTarget = Math.min(finalTarget, Math.max(target, PICK_MAX_TARGET));

  const round2 = (n: number) => Math.round(n * 100) / 100;
  const clamp1 = (n: number) => Math.min(1, Math.max(-1, n));
  return {
    targetChars: clampTarget(finalTarget),
    explicitTarget: target,
    pickLength: { factor, picks: pickLength.picks },
    style: Object.fromEntries(
      STYLE_AXES.map((a) => [a, round2(clamp1(axes[a].value))]),
    ) as StyleValues,
    stylePicks: Object.fromEntries(STYLE_AXES.map((a) => [a, axes[a].picks])) as Record<
      StyleAxis,
      number
    >,
    lengthSignals,
    dialogueVotes,
    narrationVotes,
    narration: narrationVotes.polite > narrationVotes.plain ? "polite" : "plain",
    counts,
  };
}

/**
 * 이번 답에 줄 값(M1-17). 첫 답(variant 0)은 배운 기본값, 다시 생성은 세 특성을 각각 무작위로.
 * 선호를 끄면 늘 기본값(탐색도 하지 않음 — M1-16과 같다). random은 테스트·E2E에서 재현용
 */
export function replyStyleFor(
  learned: LearnedPreferences,
  variant: number,
  opts: { enabled: boolean; random?: () => number },
): ReplyStyle {
  const base = opts.enabled
    ? { ...learned.style, targetChars: learned.targetChars }
    : { ...DEFAULT_STYLE, targetChars: DEFAULT_TARGET_CHARS };
  return exploreStyle(base, opts.enabled ? variant : 0, { clampTarget, random: opts.random });
}

/** 선호를 끈 사용자 또는 기록이 없는 사용자 */
export const NO_PREFERENCES: LearnedPreferences = computePreferences([]);
