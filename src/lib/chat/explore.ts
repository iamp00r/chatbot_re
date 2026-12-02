/**
 * 다시 생성 탐색 (M1-17). 순수 함수라 DB·LLM 없이 테스트한다.
 *
 * 첫 답(variant 0)은 늘 지금 잡힌 기본값. 다시 생성한 후보(variant 1, 2, …)는 세 특성을 **각각 무작위로** 고른다
 * (검수 중 결정 — 처음엔 고정 순서로 한 특성만 바꿨으나, 순서를 예측할 수 있고 앞 순번 특성만 자주 보여 바꿈).
 * - 길이: 기본 목표 × LENGTH_FACTORS 중 하나
 * - 전개 속도(pace): -1 장면에 머물기 / 0 기본 / 1 한 걸음 진행
 * - 묘사·대사 비율(dialogue): -1 묘사 위주 / 0 기본 / 1 대사 위주
 * 세 값이 모두 기본과 같으면 다시 뽑는다(후보는 늘 기본과 하나 이상 다르다).
 *
 * 여러 특성을 동시에 바꾸므로 한 번의 선택으로는 이유를 모른다. 대신 선택마다 특성별로 "고른 값 − 그때 후보들의 평균"을
 * 모아 평균 낸다(`preferences.ts`) — 상관없는 특성은 +와 −가 상쇄되고, 원하는 특성만 한쪽으로 쌓인다(컨조인트 분석과 같은 원리).
 *
 * 랜덤 정도(temperature)도 처음엔 특성이었으나 검수 중 뺐다: 1.09 이상에서 답에 영어·한자가 섞였다(개발 일지 M1-17).
 */

export type StyleAxis = "pace" | "dialogue";

/** 전개 속도·묘사/대사 비율의 기본값(-1~1). 길이는 따로(`targetChars`) */
export type StyleValues = Record<StyleAxis, number>;

export const DEFAULT_STYLE: StyleValues = { pace: 0, dialogue: 0 };
export const STYLE_AXES: readonly StyleAxis[] = ["pace", "dialogue"];

export type AxisScope = "user" | "room" | "off";

/**
 * 특성마다 어디까지 배우나(검수 중 결정 — 스캐터랩 블로그 "같은 유저라도 기분·장면에 따라 원하는 전개 속도·길이가
 * 시시각각 바뀐다"). "room" = 그 채팅방에서만, "user" = 모든 방 공통, "off" = 후보로 보여 주기만 하고 배우지 않음.
 * 기록은 어느 값이든 계속 남으므로 바꾸면 쌓인 기록으로 바로 다시 계산된다. 길이는 늘 모든 방 공통.
 */
export const STYLE_AXIS_SCOPE: Record<StyleAxis, AxisScope> = {
  pace: "room",
  dialogue: "room",
};

/** 이 값의 절댓값 이상이면 넛지가 들어간다 */
export const LEVEL_THRESHOLD = 0.5;

/** 다시 생성 후보의 길이 배율(기본 목표에 곱함) */
export const LENGTH_FACTORS = [0.7, 0.85, 1, 1.2, 1.4] as const;
export const LEVELS = [-1, 0, 1] as const;

export type Level = -1 | 0 | 1;

export function levelOf(value: number): Level {
  if (value <= -LEVEL_THRESHOLD) return -1;
  if (value >= LEVEL_THRESHOLD) return 1;
  return 0;
}

/** 이번 답에 줄 값. 저장(`messages.style`)·프롬프트에 그대로 쓴다 */
export type ReplyStyle = StyleValues & {
  /** 다시 생성 후보(무작위)인가. 첫 답은 false */
  random: boolean;
  /** 기본 목표 대비 길이 배율(첫 답은 1) */
  lengthFactor: number;
  targetChars: number;
};

/**
 * 문자열로 정하는 난수(mulberry32). 같은 (방, 자리, 후보 번호)면 같은 값 — 테스트에서 재현할 수 있다.
 */
export function seededRandom(seed: string): () => number {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) {
    h = Math.imul(h ^ seed.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  let a = h >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(items: readonly T[], random: () => number): T {
  return items[Math.min(items.length - 1, Math.floor(random() * items.length))];
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/**
 * 후보 번호(variant)에 줄 값. base는 지금 잡힌 기본값(길이 포함).
 * 첫 답은 기본값 그대로, 다시 생성은 세 특성을 각각 무작위로(모두 기본과 같으면 다시 뽑음).
 */
export function exploreStyle(
  base: StyleValues & { targetChars: number },
  variant: number,
  opts: { clampTarget: (n: number) => number; random?: () => number },
): ReplyStyle {
  const targetChars = opts.clampTarget(base.targetChars);
  if (variant <= 0) {
    return {
      random: false,
      lengthFactor: 1,
      targetChars,
      pace: round2(base.pace),
      dialogue: round2(base.dialogue),
    };
  }
  const random = opts.random ?? Math.random;
  const basePace = levelOf(base.pace);
  const baseDialogue = levelOf(base.dialogue);
  let factor: number = 1;
  let pace: Level = basePace;
  let dialogue: Level = baseDialogue;
  for (let i = 0; i < 50 && factor === 1 && pace === basePace && dialogue === baseDialogue; i++) {
    factor = pick(LENGTH_FACTORS, random);
    pace = pick(LEVELS, random);
    dialogue = pick(LEVELS, random);
  }
  return {
    random: true,
    lengthFactor: factor,
    targetChars: opts.clampTarget(base.targetChars * factor),
    pace,
    dialogue,
  };
}

/** DB에 남기는 모양(`messages.style`, 고른 답 기록의 후보별 값) */
export function styleForStorage(style: ReplyStyle) {
  return {
    axis: style.random ? "random" : null,
    lengthFactor: style.lengthFactor,
    pace: style.pace,
    dialogue: style.dialogue,
  };
}

export const AXIS_LABEL: Record<StyleAxis | "length" | "temperature", string> = {
  length: "길이",
  pace: "전개 속도",
  dialogue: "묘사·대사 비율",
  temperature: "랜덤 정도",
};

export const LEVEL_LABEL: Record<StyleAxis, Record<Level, string>> = {
  pace: { [-1]: "장면에 머물기", 0: "기본", 1: "한 걸음 진행" },
  dialogue: { [-1]: "묘사 위주", 0: "기본", 1: "대사 위주" },
};
