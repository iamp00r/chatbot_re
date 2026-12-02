import { describe, expect, it } from "vitest";

import {
  ANTHROPIC_TEMPERATURE_RANGE,
  DEFAULT_STYLE,
  EXPLORE_SCHEDULE,
  exploreStyle,
  levelOf,
  styleForStorage,
  temperatureRange,
  TEMPERATURE_RANGE,
  type ReplyStyle,
} from "@/lib/chat/explore";
import { describeFeedback } from "@/lib/chat/feedback-view";
import {
  clampTarget,
  computePreferences,
  MAX_TARGET_CHARS,
  NO_PREFERENCES,
  replyStyleFor,
  type FeedbackEvent,
} from "@/lib/chat/preferences";
import {
  buildChatPrompt,
  DIALOGUE_NUDGE,
  PACE_NUDGE,
  type PromptInput,
} from "@/lib/chat/prompt-builder";

const BASE = { ...DEFAULT_STYLE, targetChars: 800 };
const OPTS = { temperatureRange: TEMPERATURE_RANGE, clampTarget };

/** 기본값과 다른 축 */
function changed(s: ReplyStyle, base = BASE): string[] {
  const out: string[] = [];
  if (s.targetChars !== base.targetChars) out.push("length");
  if (s.pace !== base.pace) out.push("pace");
  if (s.dialogue !== base.dialogue) out.push("dialogue");
  if (s.temperature !== base.temperature) out.push("temperature");
  return out;
}

describe("exploreStyle: 후보마다 축 하나만", () => {
  it("첫 답(variant 0)은 기본값 그대로", () => {
    expect(exploreStyle(BASE, 0, OPTS)).toEqual({ axis: null, ...BASE });
  });

  it("다시 생성한 후보 1~9는 표시한 축 하나만 기본값과 다르다", () => {
    for (let v = 1; v <= 9; v++) {
      const s = exploreStyle(BASE, v, OPTS);
      expect(changed(s)).toEqual([s.axis]);
    }
  });

  it("앞쪽 네 후보에서 네 축을 모두 본다", () => {
    const axes = [1, 2, 3, 4].map((v) => exploreStyle(BASE, v, OPTS).axis);
    expect(new Set(axes)).toEqual(new Set(["length", "pace", "dialogue", "temperature"]));
  });

  it("순서: 짧게 → 진행 → 대사 위주 → 랜덤 높게 → 길게 → 머물기 → 묘사 위주 → 랜덤 낮게 → 조금 짧게", () => {
    const got = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((v) => exploreStyle(BASE, v, OPTS));
    expect(got.map((s) => [s.targetChars, s.pace, s.dialogue, s.temperature])).toEqual([
      [560, 0, 0, 1],
      [800, 1, 0, 1],
      [800, 0, 1, 1],
      [800, 0, 0, 1.25],
      [1080, 0, 0, 1],
      [800, -1, 0, 1],
      [800, 0, -1, 1],
      [800, 0, 0, 0.75],
      [680, 0, 0, 1],
    ]);
    // 한 바퀴 돌면 처음부터
    expect(exploreStyle(BASE, 1 + EXPLORE_SCHEDULE.length, OPTS)).toEqual(got[0]);
  });

  it("기본 단계가 이미 그 방향이면 후보는 중간(0) — 후보는 늘 기본과 다른 단계", () => {
    const base = { ...BASE, pace: 0.7 }; // 이미 "진행"
    const s = exploreStyle(base, 2, OPTS);
    expect(s.axis).toBe("pace");
    expect(s.pace).toBe(0);
    expect(levelOf(s.pace)).not.toBe(levelOf(base.pace));
  });

  it("랜덤 정도는 범위 끝에 막히면 반대쪽으로(Claude는 1.0까지)", () => {
    const claude = { temperatureRange: ANTHROPIC_TEMPERATURE_RANGE, clampTarget };
    expect(exploreStyle(BASE, 4, claude).temperature).toBe(0.75);
    expect(exploreStyle(BASE, 8, claude).temperature).toBe(0.75);
    // 배운 값이 범위 밖이면 범위 안으로
    expect(exploreStyle({ ...BASE, temperature: 1.2 }, 0, claude).temperature).toBe(1);
    expect(exploreStyle({ ...BASE, temperature: 1.2 }, 4, OPTS).temperature).toBe(1.3);
  });

  it("길이는 범위 안으로", () => {
    expect(exploreStyle({ ...BASE, targetChars: 1900 }, 5, OPTS).targetChars).toBe(
      MAX_TARGET_CHARS,
    );
  });

  it("공급사별 범위", () => {
    expect(temperatureRange("anthropic:claude-sonnet-5-5")).toBe(ANTHROPIC_TEMPERATURE_RANGE);
    expect(temperatureRange("google:gemini-3.5-flash")).toBe(TEMPERATURE_RANGE);
    expect(temperatureRange(null)).toBe(TEMPERATURE_RANGE);
  });

  it("저장 모양", () => {
    expect(styleForStorage(exploreStyle(BASE, 2, OPTS))).toEqual({
      axis: "pace",
      pace: 1,
      dialogue: 0,
      temperature: 1,
    });
  });
});

describe("replyStyleFor", () => {
  it("선호를 끄면 다시 생성도 탐색하지 않고 기본값", () => {
    const learned = { ...NO_PREFERENCES, targetChars: 500, style: { ...DEFAULT_STYLE, pace: 1 } };
    const off = replyStyleFor(learned, 3, { enabled: false, modelId: null });
    expect(off).toEqual({ axis: null, ...BASE });
  });

  it("켜면 배운 값에서 탐색", () => {
    const learned = { ...NO_PREFERENCES, targetChars: 500 };
    expect(replyStyleFor(learned, 1, { enabled: true, modelId: null }).targetChars).toBe(350);
    expect(replyStyleFor(learned, 2, { enabled: true, modelId: null }).pace).toBe(1);
  });
});

let clock = 0;
/** 첫 답(기본값)과 후보들로 고른 답 기록 만들기 */
function pickStyle(
  chosen: number,
  candidates: { axis: string | null; pace?: number; dialogue?: number; temperature?: number }[],
): FeedbackEvent {
  clock += 1;
  const styles = candidates.map((c) => ({ ...DEFAULT_STYLE, ...c }));
  return {
    kind: "pick",
    role: "character",
    beforeText: null,
    afterText: null,
    createdAt: new Date(2026, 11, 2, 0, 0, clock).toISOString(),
    detail: {
      variant: chosen,
      chars: 500,
      target: 800,
      style: styles[chosen],
      candidates: styles.map((style, variant) => ({ variant, chars: 500, target: 800, style })),
    },
  };
}

describe("computePreferences: 탐색 축", () => {
  it("기록이 없으면 기본값", () => {
    expect(computePreferences([]).style).toEqual(DEFAULT_STYLE);
  });

  it("고른 후보의 축 값 쪽으로 35%씩 — 같은 쪽을 두 번 고르면 넛지 단계가 바뀐다", () => {
    const e = pickStyle(1, [{ axis: null }, { axis: "pace", pace: 1 }]);
    const once = computePreferences([e]);
    expect(once.style.pace).toBe(0.35);
    expect(levelOf(once.style.pace)).toBe(0);
    const twice = computePreferences([
      e,
      pickStyle(1, [{ axis: null }, { axis: "pace", pace: 1 }]),
    ]);
    expect(twice.style.pace).toBe(0.58);
    expect(levelOf(twice.style.pace)).toBe(1);
    expect(twice.styleSignals.map((s) => s.axis)).toEqual(["pace", "pace"]);
    // 다른 축은 그대로
    expect(twice.style.dialogue).toBe(0);
    expect(twice.style.temperature).toBe(1);
    expect(twice.targetChars).toBe(800);
  });

  it("첫 답(기본값)을 고르면 축 값은 그대로", () => {
    const p = computePreferences([
      pickStyle(0, [{ axis: null }, { axis: "dialogue", dialogue: 1 }]),
    ]);
    expect(p.style).toEqual(DEFAULT_STYLE);
    expect(p.styleSignals).toEqual([]);
  });

  it("랜덤 정도도 같은 방식", () => {
    const p = computePreferences([
      pickStyle(1, [{ axis: null }, { axis: "temperature", temperature: 1.25 }]),
    ]);
    expect(p.style.temperature).toBe(1.09);
  });

  it("후보가 그 축에서 같거나, style이 없는 옛 기록(M1-16)이면 건너뛴다", () => {
    const old: FeedbackEvent = {
      ...pickStyle(1, [{ axis: null }, { axis: "pace", pace: 1 }]),
      detail: { chars: 500, candidates: [{ chars: 800 }, { chars: 500 }] },
    };
    expect(computePreferences([old]).style).toEqual(DEFAULT_STYLE);
    const same = pickStyle(1, [{ axis: null }, { axis: "length" }]);
    expect(computePreferences([same]).style).toEqual(DEFAULT_STYLE);
  });

  it("고른 답 한 줄에 바꾼 축이 보인다", () => {
    const e = pickStyle(1, [{ axis: null }, { axis: "pace", pace: 1 }]);
    expect(describeFeedback(e).text).toContain("바꾼 축: 전개 속도");
    const base = pickStyle(0, [{ axis: null }, { axis: "pace", pace: 1 }]);
    expect(describeFeedback(base).text).toContain("기본값 답");
  });
});

describe("프롬프트: 축 넛지", () => {
  const input: PromptInput = {
    story: { title: "찻집" },
    speaker: { id: "c1", name: "리아" },
    user: { name: "하윤" },
    history: [{ seq: 1, role: "user", characterId: null, content: "안녕하세요" }],
  };
  const nudgeOf = (p: ReturnType<typeof buildChatPrompt>) => String(p.messages.at(-1)?.content);

  it("기본 단계(±0.5 안)면 넛지가 M1-16과 똑같다", () => {
    expect(buildChatPrompt({ ...input, preferences: { pace: 0.35, dialogue: -0.4 } })).toEqual(
      buildChatPrompt(input),
    );
  });

  it("단계가 바뀌면 넛지 끝에 한 줄씩", () => {
    const p = nudgeOf(buildChatPrompt({ ...input, preferences: { pace: 1, dialogue: -1 } }));
    expect(p).toContain(PACE_NUDGE[1]);
    expect(p).toContain(DIALOGUE_NUDGE[-1]);
    expect(p.endsWith(".)")).toBe(true);
    const q = nudgeOf(buildChatPrompt({ ...input, preferences: { pace: -0.6, dialogue: 0.9 } }));
    expect(q).toContain(PACE_NUDGE[-1]);
    expect(q).toContain(DIALOGUE_NUDGE[1]);
  });

  it("v0은 축 넛지도 무시", () => {
    expect(buildChatPrompt({ ...input, promptVersion: "v0", preferences: { pace: 1 } })).toEqual(
      buildChatPrompt({ ...input, promptVersion: "v0" }),
    );
  });
});
