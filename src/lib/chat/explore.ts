/**
 * 다시 생성 탐색 축 (M1-17). 순수 함수라 DB·LLM 없이 테스트한다.
 *
 * 다시 생성한 후보(variant 1, 2, …)마다 **축 하나만** 기본값에서 바꿔 보여 준다. 그래야 사용자가 그 후보를 고른 이유를
 * 그 축으로 돌릴 수 있다. 첫 답(variant 0)은 늘 지금 잡힌 기본값이다.
 *
 * 축
 * - length(길이): 목표 글자 수에 곱하기(M1-16 그대로)
 * - pace(전개 속도): -1 = 지금 장면에 머물기, +1 = 한 걸음 진행. 넛지 한 줄로 바꾼다
 * - dialogue(묘사·대사 비율): -1 = 묘사 위주, +1 = 대사 위주. 넛지 한 줄로 바꾼다
 * - temperature(랜덤 정도): 모델 temperature. 좁은 범위(0.7~1.3, Claude는 1.0까지)
 *
 * pace·dialogue의 기본값은 -1~1 사이 연속값으로 배우고, 프롬프트에는 세 단계(level)로만 쓴다(±0.5 넘어야 넛지).
 * 그래서 0인 사용자의 프롬프트는 M1-16과 글자 하나 다르지 않다.
 */

export type StyleAxis = "pace" | "dialogue" | "temperature";
export type ExploreAxis = "length" | StyleAxis;

/** 축 기본값(사용자마다 배운다). 길이는 따로(`targetChars`) */
export type StyleValues = { pace: number; dialogue: number; temperature: number };

export const DEFAULT_STYLE: StyleValues = { pace: 0, dialogue: 0, temperature: 1 };

/** 이 값의 절댓값 이상이면 pace·dialogue 넛지가 들어간다 */
export const LEVEL_THRESHOLD = 0.5;
/** 고른 후보가 축 기본값을 옮기는 비율(차이 중 이만큼). 같은 쪽을 두 번 고르면 단계가 바뀐다(0 → 0.35 → 0.58) */
export const AXIS_STEP = 0.35;
/** 랜덤 정도 탐색 폭 */
export const TEMPERATURE_DELTA = 0.25;
/** 랜덤 정도 범위. 공급사마다 다르다(Claude는 0~1만 받는다) */
export const TEMPERATURE_RANGE: readonly [number, number] = [0.7, 1.3];
export const ANTHROPIC_TEMPERATURE_RANGE: readonly [number, number] = [0.7, 1.0];

export type Level = -1 | 0 | 1;

export function levelOf(value: number): Level {
  if (value <= -LEVEL_THRESHOLD) return -1;
  if (value >= LEVEL_THRESHOLD) return 1;
  return 0;
}

export function clampAxis(axis: StyleAxis, value: number): number {
  const [lo, hi] = axis === "temperature" ? TEMPERATURE_RANGE : [-1, 1];
  return Math.round(Math.min(hi, Math.max(lo, value)) * 100) / 100;
}

/** 모델 id(`공급사:모델`) → 그 모델에 줄 수 있는 랜덤 정도 범위 */
export function temperatureRange(modelId: string | null | undefined): readonly [number, number] {
  return modelId?.startsWith("anthropic:") ? ANTHROPIC_TEMPERATURE_RANGE : TEMPERATURE_RANGE;
}

type Step =
  | { axis: "length"; factor: number }
  | { axis: Exclude<StyleAxis, "temperature">; dir: 1 | -1 }
  | { axis: "temperature"; dir: 1 | -1 };

/**
 * 후보 순서. 사용자는 보통 한두 번만 다시 생성하므로 축을 섞어 앞쪽에서 여러 축을 보게 한다.
 * 10개 한도(variant 0~9)라 다시 생성 9번이면 한 바퀴. 넘으면 처음부터.
 */
export const EXPLORE_SCHEDULE: readonly Step[] = [
  { axis: "length", factor: 0.7 },
  { axis: "pace", dir: 1 },
  { axis: "dialogue", dir: 1 },
  { axis: "temperature", dir: 1 },
  { axis: "length", factor: 1.35 },
  { axis: "pace", dir: -1 },
  { axis: "dialogue", dir: -1 },
  { axis: "temperature", dir: -1 },
  { axis: "length", factor: 0.85 },
];

/** 이번 답에 줄 값. 저장(`messages.style`)·프롬프트·모델 호출에 그대로 쓴다 */
export type ReplyStyle = StyleValues & {
  /** 기본값에서 바꾼 축. 첫 답은 null */
  axis: ExploreAxis | null;
  targetChars: number;
};

/**
 * 후보 번호(variant)에 줄 값. base는 지금 잡힌 기본값(길이 포함), clampTarget은 길이 범위 맞추기.
 * - pace·dialogue: 기본 단계가 이미 그 방향이면 중간(0)을 보여 준다 → 후보는 늘 기본과 다른 단계
 * - temperature: 범위 끝에 막히면 반대쪽으로
 */
export function exploreStyle(
  base: StyleValues & { targetChars: number },
  variant: number,
  opts: { temperatureRange: readonly [number, number]; clampTarget: (n: number) => number },
): ReplyStyle {
  const [tLo, tHi] = opts.temperatureRange;
  const round = (n: number) => Math.round(n * 100) / 100;
  const temperature = round(Math.min(tHi, Math.max(tLo, base.temperature)));
  const out: ReplyStyle = {
    axis: null,
    targetChars: opts.clampTarget(base.targetChars),
    pace: round(base.pace),
    dialogue: round(base.dialogue),
    temperature,
  };
  if (variant <= 0) return out;

  const step = EXPLORE_SCHEDULE[(variant - 1) % EXPLORE_SCHEDULE.length];
  out.axis = step.axis;
  if (step.axis === "length") {
    out.targetChars = opts.clampTarget(base.targetChars * step.factor);
  } else if (step.axis === "temperature") {
    const up = round(Math.min(tHi, Math.max(tLo, temperature + step.dir * TEMPERATURE_DELTA)));
    out.temperature =
      up !== temperature
        ? up
        : round(Math.min(tHi, Math.max(tLo, temperature - step.dir * TEMPERATURE_DELTA)));
  } else {
    out[step.axis] = levelOf(base[step.axis]) === step.dir ? 0 : step.dir;
  }
  return out;
}

/** DB에 남기는 모양(`messages.style`, pick 기록의 후보별 값) */
export function styleForStorage(style: ReplyStyle) {
  return {
    axis: style.axis,
    pace: style.pace,
    dialogue: style.dialogue,
    temperature: style.temperature,
  };
}

export const AXIS_LABEL: Record<ExploreAxis, string> = {
  length: "길이",
  pace: "전개 속도",
  dialogue: "묘사·대사 비율",
  temperature: "랜덤 정도",
};

export const LEVEL_LABEL: Record<Exclude<StyleAxis, "temperature">, Record<Level, string>> = {
  pace: { [-1]: "장면에 머물기", 0: "기본", 1: "한 걸음 진행" },
  dialogue: { [-1]: "묘사 위주", 0: "기본", 1: "대사 위주" },
};
