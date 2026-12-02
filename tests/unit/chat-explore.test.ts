import { describe, expect, it } from "vitest";

import {
  DEFAULT_STYLE,
  exploreStyle,
  LENGTH_FACTORS,
  levelOf,
  seededRandom,
  STYLE_AXIS_SCOPE,
  styleForStorage,
} from "@/lib/chat/explore";
import { describeFeedback } from "@/lib/chat/feedback-view";
import {
  clampTarget,
  computePreferences,
  NO_PREFERENCES,
  pickAxisSignal,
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
const OPTS = { clampTarget };

describe("exploreStyle: 다시 생성 후보는 세 특성을 각각 무작위로", () => {
  it("첫 답(variant 0)은 기본값 그대로", () => {
    expect(exploreStyle(BASE, 0, OPTS)).toEqual({ random: false, lengthFactor: 1, ...BASE });
  });

  it("후보는 길이 배율·전개·대사 비율을 정해진 값 중에서 고르고, 늘 기본과 하나 이상 다르다", () => {
    const random = seededRandom("test");
    for (let i = 0; i < 300; i++) {
      const s = exploreStyle(BASE, 1 + (i % 9), { ...OPTS, random });
      expect(s.random).toBe(true);
      expect(LENGTH_FACTORS).toContain(s.lengthFactor);
      expect([-1, 0, 1]).toContain(s.pace);
      expect([-1, 0, 1]).toContain(s.dialogue);
      expect(s.lengthFactor !== 1 || s.pace !== 0 || s.dialogue !== 0).toBe(true);
      expect(s.targetChars).toBe(clampTarget(800 * s.lengthFactor));
    }
  });

  it("여러 특성이 동시에 바뀌고, 고루 나온다(고정 순서가 아님)", () => {
    const random = seededRandom("spread");
    const got = Array.from({ length: 900 }, () => exploreStyle(BASE, 1, { ...OPTS, random }));
    const multi = got.filter(
      (s) => [s.lengthFactor !== 1, s.pace !== 0, s.dialogue !== 0].filter(Boolean).length >= 2,
    );
    expect(multi.length).toBeGreaterThan(got.length / 2);
    for (const level of [-1, 0, 1]) {
      const n = got.filter((s) => s.pace === level).length;
      expect(n).toBeGreaterThan(200); // 대략 1/3씩
    }
  });

  it("기본값이 이미 '진행'이면 '진행·기본 길이·기본 대사'는 기본과 같으니 나오지 않는다", () => {
    const base = { ...BASE, pace: 0.7 };
    const random = seededRandom("base");
    for (let i = 0; i < 300; i++) {
      const s = exploreStyle(base, 1, { ...OPTS, random });
      expect(s.lengthFactor === 1 && s.pace === 1 && s.dialogue === 0).toBe(false);
    }
  });

  it("같은 씨앗이면 같은 후보(재현 가능), 다르면 달라진다", () => {
    const a = exploreStyle(BASE, 1, { ...OPTS, random: seededRandom("room:5:1") });
    const b = exploreStyle(BASE, 1, { ...OPTS, random: seededRandom("room:5:1") });
    expect(a).toEqual(b);
    const many = new Set(
      Array.from({ length: 20 }, (_, i) =>
        JSON.stringify(exploreStyle(BASE, 1, { ...OPTS, random: seededRandom(`room:5:${i}`) })),
      ),
    );
    expect(many.size).toBeGreaterThan(5);
  });

  it("저장 모양", () => {
    const s = exploreStyle(BASE, 1, { ...OPTS, random: () => 0 }); // 0.7배·머물기·묘사 위주
    expect(styleForStorage(s)).toEqual({
      axis: "random",
      lengthFactor: 0.7,
      pace: -1,
      dialogue: -1,
    });
    expect(styleForStorage(exploreStyle(BASE, 0, OPTS)).axis).toBeNull();
  });
});

describe("replyStyleFor", () => {
  it("선호를 끄면 다시 생성도 탐색하지 않고 기본값", () => {
    const learned = { ...NO_PREFERENCES, targetChars: 500, style: { pace: 1, dialogue: 0 } };
    expect(replyStyleFor(learned, 3, { enabled: false })).toEqual({
      random: false,
      lengthFactor: 1,
      ...BASE,
    });
  });

  it("켜면 배운 값에서 탐색", () => {
    const learned = { ...NO_PREFERENCES, targetChars: 500 };
    const s = replyStyleFor(learned, 1, { enabled: true, random: () => 0 });
    expect(s.targetChars).toBe(350);
    expect(s.pace).toBe(-1);
  });
});

let clock = 0;
type Cand = { pace?: number; dialogue?: number; target?: number };
/**
 * 고른 답 기록 만들기. candidates[0]이 첫 답(기본값). 기본으로 답 3개 이상(강한 신호)이 되게 기본값 후보를 채운다.
 */
function pickOf(
  chosen: number,
  candidates: Cand[],
  { weak = false, roomId = "r1" }: { weak?: boolean; roomId?: string } = {},
): FeedbackEvent {
  clock += 1;
  const list = [...candidates];
  while (!weak && list.length < 3) list.push({});
  const full = list.map((c, i) => ({
    variant: i,
    chars: 500,
    target: c.target ?? 800,
    style: { axis: i === 0 ? null : "random", pace: c.pace ?? 0, dialogue: c.dialogue ?? 0 },
  }));
  return {
    roomId,
    kind: "pick",
    role: "character",
    beforeText: null,
    afterText: null,
    createdAt: new Date(2026, 11, 2, 0, 0, clock).toISOString(),
    detail: {
      variant: chosen,
      chars: 500,
      target: full[chosen].target,
      style: full[chosen].style,
      candidates: full,
    },
  };
}

describe("computePreferences: 고른 값 − 후보 평균", () => {
  const inRoom = (events: FeedbackEvent[], id = "r1") =>
    computePreferences(events, { id, events: events.filter((e) => e.roomId === id) });
  const advance = (opts?: { weak?: boolean; roomId?: string }) =>
    pickOf(1, [{}, { pace: 1 }], opts); // 후보 단계 0·1·0, 평균 1/3 → +2/3

  it("기록이 없으면 기본값", () => {
    expect(computePreferences([]).style).toEqual(DEFAULT_STYLE);
  });

  it("배우는 범위: 전개 속도·묘사/대사 비율은 방마다(검수 중 결정)", () => {
    expect(STYLE_AXIS_SCOPE).toEqual({ pace: "room", dialogue: "room" });
  });

  it("신호 = 고른 답의 단계 − 후보 단계의 평균. 후보가 모두 같으면 신호 없음", () => {
    expect(pickAxisSignal(advance().detail, "pace")).toBeCloseTo(2 / 3);
    expect(pickAxisSignal(advance().detail, "dialogue")).toBeNull();
    expect(pickAxisSignal(pickOf(0, [{}, { pace: 1 }]).detail, "pace")).toBeCloseTo(-1 / 3);
  });

  it("한 번으로는 단계가 안 바뀌고, 같은 쪽을 계속 고르면 바뀐다(평균에 '0'을 2개 미리 넣음)", () => {
    expect(levelOf(inRoom([advance()]).style.pace)).toBe(0); // (2/3)/3 = 0.22
    expect(levelOf(inRoom([advance(), advance()]).style.pace)).toBe(0); // (4/3)/4 = 0.33
    const strong = pickOf(1, [{ pace: -1 }, { pace: 1 }, { pace: -1 }]); // +1.33
    expect(inRoom([strong, strong]).style.pace).toBe(0.67);
    expect(levelOf(inRoom([strong, strong]).style.pace)).toBe(1);
  });

  it("여러 특성이 함께 바뀐 후보를 골라도, 상관없는 특성은 서로 상쇄된다", () => {
    // 전개는 늘 '진행'을 고르고, 대사 비율은 고른 답이 한 번은 대사 위주, 한 번은 묘사 위주
    const a = pickOf(1, [{}, { pace: 1, dialogue: 1 }, { pace: -1, dialogue: -1 }]);
    const b = pickOf(1, [{}, { pace: 1, dialogue: -1 }, { pace: -1, dialogue: 1 }]);
    const p = inRoom([a, b, a, b]);
    expect(levelOf(p.style.pace)).toBe(1);
    expect(p.style.dialogue).toBe(0);
  });

  it("방마다 따로: 다른 방에서 고른 것은 이 방에 영향이 없고, 방을 주지 않으면 기본값", () => {
    const elsewhere = [advance({ roomId: "r2" }), advance({ roomId: "r2" })];
    expect(inRoom(elsewhere, "r1").style.pace).toBe(0);
    expect(inRoom(elsewhere, "r2").style.pace).toBeGreaterThan(0);
    expect(computePreferences(elsewhere).style.pace).toBe(0);
  });

  it('"off"면 배우지 않고, 같은 기록으로 다시 켜면 바로 계산된다', () => {
    const events = [advance(), advance()];
    const room = { id: "r1", events };
    expect(computePreferences(events, room, { pace: "off", dialogue: "off" }).style).toEqual(
      DEFAULT_STYLE,
    );
    expect(computePreferences(events, room).style.pace).toBe(0.33);
    expect(
      computePreferences(events, undefined, { pace: "user", dialogue: "user" }).style.pace,
    ).toBe(0.33);
  });

  it("답 2개에서 고른 것은 절반 무게", () => {
    const weak = pickOf(1, [{}, { dialogue: 1 }], { weak: true }); // 신호 +0.5, 무게 0.5
    expect(inRoom([weak]).style.dialogue).toBe(0.1); // 0.25 / 2.5
  });

  it("값이 없는 옛 기록(M1-16)은 건너뛴다", () => {
    const old: FeedbackEvent = {
      ...advance(),
      detail: { chars: 500, candidates: [{ chars: 800 }, { chars: 500 }] },
    };
    expect(inRoom([old]).style).toEqual(DEFAULT_STYLE);
  });

  it("길이: 고른 답 ÷ 후보 평균을 모아 배율로(모든 방 공통)", () => {
    const short = pickOf(1, [{ target: 800 }, { target: 560 }, { target: 1120 }]); // 560 / 826
    const p = computePreferences([short, short]);
    expect(p.pickLength.picks).toBe(2);
    expect(p.pickLength.factor).toBeLessThan(1);
    expect(p.targetChars).toBe(clampTarget(800 * p.pickLength.factor));
  });

  it("고른 답 한 줄: 무작위 후보면 그 답의 특성, 첫 답이면 '기본값 답'", () => {
    const e = pickOf(1, [{}, { pace: 1, dialogue: -1, target: 560 }]);
    (e.detail.style as Record<string, unknown>).lengthFactor = 0.7;
    expect(describeFeedback(e).text).toContain("고른 답: 짧게 · 한 걸음 진행 · 묘사 위주");
    expect(describeFeedback(pickOf(0, [{}, { pace: 1 }])).text).toContain("기본값 답");
  });
});

function likeOf(
  style: { pace?: number; dialogue?: number; lengthFactor?: number } | null,
  roomId = "r1",
): FeedbackEvent {
  clock += 1;
  return {
    roomId,
    kind: "like",
    role: "character",
    beforeText: null,
    afterText: null,
    createdAt: new Date(2026, 11, 2, 0, 0, clock).toISOString(),
    detail: {
      variant: 1,
      chars: 500,
      target: 800,
      style: style && { axis: "random", pace: 0, dialogue: 0, lengthFactor: 1, ...style },
      candidates: [],
    },
  };
}

describe("좋아요(M1-18): 한 번이면 바로 바뀐다", () => {
  const inRoom = (events: FeedbackEvent[], id = "r1") =>
    computePreferences(events, { id, events: events.filter((e) => e.roomId === id) });

  it("좋아요한 답의 단계 쪽으로 한 번에 넛지 단계가 바뀐다(1 × 4 ÷ 6 = 0.67)", () => {
    const p = inRoom([likeOf({ pace: 1, dialogue: -1 })]);
    expect(p.style).toEqual({ pace: 0.67, dialogue: -0.67 });
    expect(levelOf(p.style.pace)).toBe(1);
    expect(levelOf(p.style.dialogue)).toBe(-1);
    expect(p.stylePicks).toEqual({ pace: 1, dialogue: 1 });
  });

  it("취소하면 기록이 지워지므로 원래대로", () => {
    expect(inRoom([]).style).toEqual(DEFAULT_STYLE);
  });

  it("길이는 그 답의 길이 배율로(모든 방 공통)", () => {
    const p = computePreferences([likeOf({ lengthFactor: 0.7 })]);
    expect(p.pickLength.factor).toBe(0.79); // ln 0.7 × 4 ÷ 6
    expect(p.targetChars).toBe(630);
  });

  it("기본값 답(첫 답)에 좋아요하면 그 단계(기본)를 굳힌다", () => {
    const base = likeOf({ pace: 0 });
    (base.detail.style as Record<string, unknown>).axis = null;
    const p = inRoom([pickOf(1, [{}, { pace: 1 }]), base]);
    expect(Math.abs(p.style.pace)).toBeLessThan(0.2);
  });

  it("다른 방의 좋아요는 이 방의 전개·대사에 영향이 없다", () => {
    expect(inRoom([likeOf({ pace: 1 }, "r2")], "r1").style.pace).toBe(0);
  });

  it("값이 없는 옛 답(M1-17 전)은 특성을 건너뛴다", () => {
    expect(inRoom([likeOf(null)]).style).toEqual(DEFAULT_STYLE);
  });

  it("반응 기록 한 줄", () => {
    expect(describeFeedback(likeOf({ pace: 1, lengthFactor: 0.7 }))).toEqual({
      label: "좋아요",
      text: "캐릭터 답 500자 · 짧게 · 한 걸음 진행",
    });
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
