import { describe, expect, it } from "vitest";

import { describeFeedback } from "@/lib/chat/feedback-view";
import { detectDialogueStyle } from "@/lib/chat/format-detect";
import {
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

  it("고른 답의 길이 쪽으로 조금씩(30%) 옮긴다", () => {
    const p = computePreferences([pick(500, [800, 500, 1100])]);
    expect(p.targetChars).toBe(710); // 800 + 0.3 × (500 − 800)
    const p2 = computePreferences([pick(500, [800, 500, 900]), pick(500, [700, 500, 900])]);
    expect(p2.targetChars).toBe(650); // 710 → 710 + 0.3 × (500 − 710) = 647 → 650
    expect(p2.lengthSignals.map((s) => s.kind)).toEqual(["pick", "pick"]);
  });

  it("답 2개에서 고른 것은 약한 신호라 절반만(M1-17 검수, 3개 이상이 강한 신호)", () => {
    expect(pickWeight(pick(500, [800, 500]).detail)).toBe(PICK_WEAK_WEIGHT);
    expect(pickWeight(pick(500, [800, 500, 1100]).detail)).toBe(1);
    // 지운 후보도 번호는 남아 만든 답 수로 센다(variant 0, 2 → 3개)
    expect(pickWeight({ candidates: [{ variant: 0 }, { variant: 2 }] })).toBe(1);
    expect(computePreferences([pick(500, [800, 500])]).targetChars).toBe(760); // 800 + 0.15 × (−300) = 755
  });

  it("고른 답만으로는 1,400자 위로 올리지 않는다(고른 답은 긴 쪽으로 치우친다). OOC로는 넘는다", () => {
    const long = (from: number) => pick(2000, [from, 2000, from]);
    let events = [long(800), long(800), long(800), long(800), long(800), long(800)];
    expect(computePreferences(events).targetChars).toBe(PICK_MAX_TARGET);
    events = [ev({ kind: "ooc", afterText: "1800자로 써 줘" }), long(1800)];
    expect(computePreferences(events).targetChars).toBe(1800); // 이미 위면 고른 답으로 더 올리지 않음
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
    expect(computePreferences([e]).targetChars).toBe(880); // 800 + 0.3 × (1080 − 800)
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
    // 검수 기록 그대로: 800 → 880(1,080 고름) → 970(1,190 고름) → 730(짧게)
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
    expect(computePreferences(sorted).lengthSignals.map((s) => s.target)).toEqual([880, 970, 730]);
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
