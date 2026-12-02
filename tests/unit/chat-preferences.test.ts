import { describe, expect, it } from "vitest";

import { describeFeedback } from "@/lib/chat/feedback-view";
import { detectDialogueStyle } from "@/lib/chat/format-detect";
import {
  clampTarget,
  classifyOocLength,
  computePreferences,
  DEFAULT_TARGET_CHARS,
  MAX_TARGET_CHARS,
  MIN_TARGET_CHARS,
  PICK_MAX_TARGET,
  PICK_WEAK_WEIGHT,
  pickWeight,
  sortFeedback,
  type FeedbackEvent,
} from "@/lib/chat/preferences";
import { buildChatPrompt, type PromptInput } from "@/lib/chat/prompt-builder";

let clock = 0;
function ev(e: Partial<FeedbackEvent> & Pick<FeedbackEvent, "kind">): FeedbackEvent {
  clock += 1;
  return {
    role: null,
    beforeText: null,
    afterText: null,
    detail: {},
    createdAt: new Date(2026, 11, 2, 0, 0, clock).toISOString(),
    ...e,
  };
}

function pick(chosen: number, candidates: number[]): FeedbackEvent {
  return ev({
    kind: "pick",
    role: "character",
    detail: { chars: chosen, candidates: candidates.map((chars, variant) => ({ variant, chars })) },
  });
}

describe("computePreferences: 길이", () => {
  it("기록이 없으면 기본 800자", () => {
    const p = computePreferences([]);
    expect(p.targetChars).toBe(DEFAULT_TARGET_CHARS);
    expect(p.lengthSignals).toEqual([]);
    expect(p.narration).toBe("plain");
  });

  it("고른 답: ln(고른 길이 ÷ 후보 평균)을 모아 평균('0' 2개를 미리 넣음) 낸 배율을 곱한다(M1-17 검수)", () => {
    const p = computePreferences([pick(500, [800, 500, 1100])]);
    // ln(500/800) = −0.47 → /3 = −0.157 → ×0.85 → 680
    expect(p.pickLength).toEqual({ factor: 0.85, picks: 1 });
    expect(p.targetChars).toBe(680);
    expect(p.explicitTarget).toBe(800);
    expect(p.lengthSignals).toEqual([]); // 고른 답은 직접 요청 기록에 넣지 않는다
    const p2 = computePreferences([pick(500, [800, 500, 1100]), pick(500, [800, 500, 1100])]);
    expect(p2.pickLength.factor).toBe(0.79); // −0.94 / 4
    expect(p2.targetChars).toBe(630);
  });

  it("답 2개에서 고른 것은 약한 신호라 절반만(M1-17 검수, 3개 이상이 강한 신호)", () => {
    expect(pickWeight(pick(500, [800, 500]).detail)).toBe(PICK_WEAK_WEIGHT);
    expect(pickWeight(pick(500, [800, 500, 1100]).detail)).toBe(1);
    // 지운 후보도 번호는 남아 만든 답 수로 센다(variant 0, 2 → 3개)
    expect(pickWeight({ candidates: [{ variant: 0 }, { variant: 2 }] })).toBe(1);
    // ln(500/650) × 0.5 / 2.5 = −0.05 → ×0.95
    expect(computePreferences([pick(500, [800, 500])]).targetChars).toBe(760);
  });

  it("고른 답 보정만으로는 1,400자 위로 올리지 않는다(고른 답은 긴 쪽으로 치우친다). OOC로는 넘는다", () => {
    const long = pick(2000, [800, 2000, 800]);
    const many = Array.from({ length: 10 }, () => long);
    expect(computePreferences(many).pickLength.factor).toBe(1.53); // ln(2000/1200) × 10 / 12
    expect(computePreferences(many).targetChars).toBe(1220);
    const fromOoc = [ev({ kind: "ooc", afterText: "1000자로 써 줘" }), ...many];
    expect(computePreferences(fromOoc).targetChars).toBe(PICK_MAX_TARGET); // 1,000 × 1.53 = 1,530 → 1,400
    const above = [ev({ kind: "ooc", afterText: "1800자로 써 줘" }), ...many];
    expect(computePreferences(above).targetChars).toBe(1800); // 이미 위면 고른 답으로 더 올리지 않음
  });

  it("후보 길이가 비슷하면(15% 안) 길이로 고른 게 아니라 무시", () => {
    expect(computePreferences([pick(800, [800, 760])]).targetChars).toBe(800);
    // 후보가 하나뿐인 기록도 무시
    expect(computePreferences([pick(300, [300])]).targetChars).toBe(800);
  });

  it("고른 답: 후보에 준 목표 길이가 있으면 실제 글자 수 대신 목표로 본다(모델이 늘 짧게 써도 목표가 끝없이 줄지 않게)", () => {
    const e = ev({
      kind: "pick",
      role: "character",
      detail: {
        chars: 300,
        target: 1080,
        candidates: [
          { variant: 0, chars: 350, target: 800 },
          { variant: 2, chars: 300, target: 1080 },
        ],
      },
    });
    // ln(1080 ÷ 940) = 0.139 → /2 무게 0.5(답 2개… variant 2라 3개로 셈 → 무게 1) → /3 = 0.046 → ×1.05
    expect(computePreferences([e]).pickLength.factor).toBe(1.05);
    expect(computePreferences([e]).targetChars).toBe(840);
  });

  it("고친 답: 길이가 15% 넘게 바뀌면 그 비율만큼(0.5~1.5배) 목표를 옮긴다", () => {
    const long = "가".repeat(1000);
    const short = "가".repeat(600);
    const p = computePreferences([
      ev({ kind: "edit", role: "character", beforeText: long, afterText: short }),
    ]);
    expect(p.targetChars).toBe(700); // 800 × 0.6 = 480 → 800 + 0.3 × (480 − 800) = 704 → 700
    // 아주 짧게 고쳐도 한 번에 0.5배까지만
    const tiny = computePreferences([
      ev({ kind: "edit", role: "character", beforeText: long, afterText: "가" }),
    ]);
    expect(tiny.targetChars).toBe(680); // 800 × 0.5 = 400 → 680
    // 조금 고친 것(오타)은 길이 신호가 아니다
    const q = computePreferences([
      ev({ kind: "edit", role: "character", beforeText: long, afterText: "나" + long.slice(1) }),
    ]);
    expect(q.targetChars).toBe(800);
    // 내 메시지를 고친 것은 답 길이와 상관없다
    const r = computePreferences([
      ev({ kind: "edit", role: "user", beforeText: long, afterText: "가".repeat(400) }),
    ]);
    expect(r.targetChars).toBe(800);
  });

  it("OOC 부탁: 짧게·길게는 크게, 'N자'는 그 값", () => {
    expect(computePreferences([ev({ kind: "ooc", afterText: "좀 짧게 해 줘" })]).targetChars).toBe(
      600,
    );
    expect(computePreferences([ev({ kind: "ooc", afterText: "더 자세히" })]).targetChars).toBe(
      1040,
    );
    expect(computePreferences([ev({ kind: "ooc", afterText: "500자 정도로" })]).targetChars).toBe(
      500,
    );
    expect(computePreferences([ev({ kind: "ooc", afterText: "다음 장면으로" })]).targetChars).toBe(
      800,
    );
  });

  it("범위는 200~2,000자", () => {
    const many = Array.from({ length: 20 }, () => ev({ kind: "ooc", afterText: "짧게" }));
    expect(computePreferences(many).targetChars).toBe(MIN_TARGET_CHARS);
    expect(computePreferences([ev({ kind: "ooc", afterText: "5000자" })]).targetChars).toBe(
      MAX_TARGET_CHARS,
    );
  });

  it("지운 답·되감기는 세기만 하고 선호에 넣지 않는다", () => {
    const p = computePreferences([
      ev({ kind: "delete", role: "character", beforeText: "가".repeat(1500) }),
      ev({ kind: "rewind", detail: { removed: 3 } }),
    ]);
    expect(p.targetChars).toBe(800);
    expect(p.counts).toMatchObject({ delete: 1, rewind: 1 });
  });
});

describe("sortFeedback", () => {
  it("한 번의 보내기에서 남은 고른 답·OOC(같은 시각)는 seq 순 — 긴 답을 고른 뒤 '짧게'가 나중에 적용", () => {
    const at = "2026-12-02T12:04:13.650Z";
    const picked = {
      ...pick(1190, [800, 620, 1190]),
      detail: {
        chars: 947,
        target: 1190,
        candidates: [
          { chars: 639, target: 800 },
          { chars: 515, target: 620 },
          { chars: 947, target: 1190 },
        ],
      },
      createdAt: at,
      seq: 9,
    };
    const ooc = { ...ev({ kind: "ooc", afterText: "OOC:좀 짧게 써줘" }), createdAt: at, seq: 10 };
    const before = { ...pick(1080, [800, 560, 1080]), createdAt: "2026-12-02T12:03:13Z", seq: 7 };
    // 직접 요청(OOC "짧게")은 순서대로 800 → 600, 고른 답(긴 쪽 두 번)은 배율로 곱한다
    before.detail = {
      chars: 644,
      target: 1080,
      candidates: [
        { chars: 426, target: 800 },
        { chars: 382, target: 560 },
        { chars: 644, target: 1080 },
      ],
    };
    const sorted = sortFeedback([ooc, picked, before]);
    expect(sorted.map((e) => e.kind)).toEqual(["pick", "pick", "ooc"]);
    const p = computePreferences(sorted);
    expect(p.lengthSignals.map((s) => s.target)).toEqual([600]);
    expect(p.pickLength.picks).toBe(2);
    expect(p.targetChars).toBe(clampTarget(600 * p.pickLength.factor));
    expect(p.pickLength.factor).toBeGreaterThan(1);
  });
});

describe("classifyOocLength", () => {
  it.each([
    ["너무 길어", "shorter"],
    ["답이 길어서 읽기 힘들어", "shorter"],
    ["짧게 부탁해", "shorter"],
    ["간단히", "shorter"],
    ["너무 짧아", "longer"],
    ["길게 써 줘", "longer"],
    ["좀 더 자세히", "longer"],
    ["다음 날로 넘어가자", null],
  ])("%s → %s", (text, type) => {
    expect(classifyOocLength(text)?.type ?? null).toBe(type);
  });

  it("글자 수를 말하면 그 값", () => {
    expect(classifyOocLength("한 1200자로")).toEqual({ type: "chars", chars: 1200 });
  });
});

describe("computePreferences: 형식·지문 말투", () => {
  it("고친 답에 대사 따옴표를 넣으면 quotes, 빼면 plain", () => {
    const add = ev({
      kind: "edit",
      role: "character",
      beforeText: "*웃는다.*\n오늘은 유자차뿐이에요.",
      afterText: '*웃는다.*\n"오늘은 유자차뿐이에요."',
    });
    expect(computePreferences([add]).dialogueVotes).toEqual({ quotes: 1, plain: 0 });
    const remove = ev({
      kind: "edit",
      role: "character",
      beforeText: add.afterText,
      afterText: add.beforeText,
    });
    expect(computePreferences([add, remove, remove]).dialogueVotes).toEqual({
      quotes: 1,
      plain: 2,
    });
  });

  it("지문을 존댓말로 고치면 polite, 평서체로 고치면 plain", () => {
    const polite = ev({
      kind: "edit",
      role: "character",
      beforeText: "*고개를 든다.* 왔어요?",
      afterText: "*고개를 듭니다.* 왔어요?",
    });
    expect(computePreferences([polite]).narration).toBe("polite");
    const plain = ev({
      kind: "edit",
      role: "character",
      beforeText: polite.afterText,
      afterText: polite.beforeText,
    });
    expect(computePreferences([polite, plain, plain]).narration).toBe("plain");
  });

  it("고친 답의 따옴표 표는 대화의 형식 감지에 더해진다", () => {
    const names = { user: "하윤", char: "리아" };
    const history = [{ role: "user" as const, content: "*웃는다* 유자차 주세요." }];
    expect(detectDialogueStyle(history, names)).toBe("plain");
    expect(detectDialogueStyle(history, names, { quotes: 1, plain: 0 })).toBe("quotes");
  });
});

describe("프롬프트 반영", () => {
  const input: PromptInput = {
    story: { title: "찻집" },
    speaker: { id: "c1", name: "리아" },
    user: { name: "하윤" },
    history: [{ seq: 1, role: "user", characterId: null, content: "안녕하세요" }],
  };
  const nudgeOf = (p: ReturnType<typeof buildChatPrompt>) => String(p.messages.at(-1)?.content);

  it("선호가 기본값이면 M1-14 v1 프롬프트와 똑같다", () => {
    expect(
      buildChatPrompt({ ...input, preferences: { targetChars: 800, narration: "plain" } }),
    ).toEqual(buildChatPrompt(input));
  });

  it("목표 길이·존댓말 지문이 규칙과 넛지에 들어간다", () => {
    const p = buildChatPrompt({
      ...input,
      preferences: { targetChars: 520, narration: "polite" },
    });
    expect(nudgeOf(p)).toContain("공백 포함 520자 안팎");
    expect(nudgeOf(p)).toContain("지문은 존댓말");
    expect(p.instructions).toContain("현재형 존댓말('-습니다'·'-요')로");
  });

  it("v0(기준선)은 선호를 무시한다", () => {
    const v0 = buildChatPrompt({ ...input, promptVersion: "v0" });
    expect(
      buildChatPrompt({
        ...input,
        promptVersion: "v0",
        preferences: {
          targetChars: 300,
          narration: "polite",
          dialogueVotes: { quotes: 5, plain: 0 },
        },
      }),
    ).toEqual(v0);
  });
});

describe("describeFeedback", () => {
  it("기록 종류마다 한 줄", () => {
    expect(describeFeedback(pick(500, [800, 500])).text).toBe(
      "후보 2개(800자 · 500자) 중 500자를 골라 이어 감",
    );
    expect(
      describeFeedback(
        ev({ kind: "edit", role: "character", beforeText: "가나다", afterText: "가" }),
      ).text,
    ).toBe("캐릭터 답 3자 → 1자");
    expect(describeFeedback(ev({ kind: "rewind", detail: { removed: 4 } })).text).toBe(
      "메시지 4개를 지우고 되돌아감",
    );
    expect(describeFeedback(ev({ kind: "ooc", afterText: "짧게" }))).toEqual({
      label: "OOC 요청",
      text: "<짧게>",
    });
  });
});
