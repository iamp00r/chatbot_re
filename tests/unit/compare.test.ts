import { describe, expect, it } from "vitest";

import { CHAT_MODELS } from "@/lib/chat/models";

import { parseExampleDialogue } from "@/lib/characters/example-dialogue";
import {
  buildComparePrompt,
  buildLabelHistory,
  CompareConfigError,
  candidateName,
  DEFAULT_COMPARE_MODELS,
  parseCandidate,
  labelOf,
  parseCompareModels,
  shuffle,
  summarize,
  summarizeChecks,
  type CompareReplyRow,
} from "@/lib/compare/compare";
import { DEMO_SCENARIO, getScenario } from "@/lib/compare/scenarios";

describe("parseCompareModels", () => {
  it("비우면 기본 후보 4종: 채팅 모델 2개 × 프롬프트 v2/v3(상태창 비교, M2 묶음 C2)", () => {
    expect(parseCompareModels(undefined)).toEqual(DEFAULT_COMPARE_MODELS);
    expect(parseCompareModels(" , ")).toEqual(DEFAULT_COMPARE_MODELS);
    expect(DEFAULT_COMPARE_MODELS).toEqual(
      CHAT_MODELS.flatMap((m) => [`${m.id}@v2`, `${m.id}@v3`]),
    );
  });

  it("@프롬프트 버전: 적으면 그 버전, 없으면 지금 버전. 이름에 함께 보인다", () => {
    expect(parseCandidate("google:x@v0")).toMatchObject({
      candidate: "google:x@v0",
      modelId: "google:x",
      reasoning: "none",
      promptVersion: "v0",
    });
    expect(parseCandidate("google:x#medium@ v0 ")).toMatchObject({
      candidate: "google:x#medium@v0",
      reasoning: "medium",
      promptVersion: "v0",
    });
    expect(parseCandidate("google:x").promptVersion).toBe("v3");
    expect(() => parseCandidate("google:x@v9")).toThrow(/프롬프트 버전/);
    expect(() => parseCandidate("google:x@v0@v1")).toThrow(/@이 두 번/);
    expect(candidateName("google:x#medium@v0")).toBe("google:x · 추론 medium · 프롬프트 v0");
    expect(candidateName("google:x@v1")).toBe("google:x · 프롬프트 v1");
  });

  it("~탐색 축(M1-17): 넛지 축은 단계로, 랜덤 정도는 값으로. 이름에 함께 보인다", () => {
    expect(parseCandidate("google:x@v2~pace=advance")).toMatchObject({
      candidate: "google:x@v2~pace=advance",
      promptVersion: "v2",
      style: { pace: 1 },
    });
    expect(parseCandidate("google:x~dialogue=description~temp=1.2")).toMatchObject({
      candidate: "google:x~dialogue=description~temp=1.2",
      style: { dialogue: -1, temperature: 1.2 },
    });
    expect(parseCandidate("google:x").style).toEqual({});
    expect(() => parseCandidate("google:x~pace=fast")).toThrow(/stay, advance/);
    expect(() => parseCandidate("google:x~pace=stay~pace=advance")).toThrow(/한 번만/);
    expect(() => parseCandidate("google:x~temp=3")).toThrow(/temp/);
    expect(() => parseCandidate("google:x~mood=1")).toThrow(/pace, dialogue, temp/);
    expect(candidateName("google:x@v2~pace=stay")).toBe("google:x · 프롬프트 v2 · pace=stay");
    // 같은 모델·버전이라도 축이 다르면 다른 후보
    expect(parseCompareModels("google:x,google:x~pace=advance")).toHaveLength(2);
  });

  it("~넛지 축은 비교 프롬프트의 넛지에 들어가고, 없으면 그대로", () => {
    const history = buildLabelHistory(DEMO_SCENARIO, [{ turn: 1, userContent: "안녕" }], [], "A");
    const plain = buildComparePrompt(DEMO_SCENARIO, history);
    const nudgeOf = (p: typeof plain) => String(p.messages.at(-1)?.content);
    expect(buildComparePrompt(DEMO_SCENARIO, history, { style: { temperature: 1.2 } })).toEqual(
      plain,
    );
    const paced = buildComparePrompt(DEMO_SCENARIO, history, { style: { pace: 1 } });
    expect(nudgeOf(paced)).toContain("한 걸음 진행");
    expect(paced.instructions).toBe(plain.instructions);
  });

  it("쉼표로 나누고 공백을 정리한다", () => {
    expect(parseCompareModels(" google:a , anthropic:claude-sonnet-5-5 ")).toEqual([
      "google:a",
      "anthropic:claude-sonnet-5-5",
    ]);
  });

  it("공급사·개수·중복을 검사한다", () => {
    expect(() => parseCompareModels("mistral:x,google:a")).toThrow(/mistral/);
    expect(() => parseCompareModels("google:a")).toThrow(CompareConfigError);
    expect(() => parseCompareModels("google:a,google:a")).toThrow(/두 번/);
    // 추론 정도가 다르면 다른 후보, 같으면 중복
    expect(parseCompareModels("google:a#none,google:a#medium")).toEqual([
      "google:a#none",
      "google:a#medium",
    ]);
    expect(() => parseCompareModels("google:a#low,google:a#low")).toThrow(/두 번/);
    expect(() =>
      parseCompareModels(Array.from({ length: 7 }, (_, i) => `google:m${i}`).join(",")),
    ).toThrow(/2~6/);
  });
});

describe("parseCandidate · candidateName", () => {
  it("#뒤는 추론 정도, 없으면 채팅과 같은 none", () => {
    expect(parseCandidate("google:gemini-3.5-flash#medium")).toMatchObject({
      candidate: "google:gemini-3.5-flash#medium",
      modelId: "google:gemini-3.5-flash",
      reasoning: "medium",
    });
    expect(parseCandidate(" anthropic:claude-sonnet-5-5 ")).toMatchObject({
      candidate: "anthropic:claude-sonnet-5-5",
      reasoning: "none",
      explicit: false,
    });
  });

  it("모르는 추론 정도·#두 번·모르는 공급사는 오류", () => {
    expect(() => parseCandidate("google:a#max")).toThrow(CompareConfigError);
    expect(() => parseCandidate("google:a#low#high")).toThrow(/두 번/);
    expect(() => parseCandidate("mistral:a#low")).toThrow(/mistral/);
  });

  it("화면 이름", () => {
    expect(candidateName("google:a#medium")).toBe("google:a · 추론 medium");
    expect(candidateName("google:a")).toBe("google:a");
  });
});

describe("shuffle · labelOf", () => {
  it("원소는 그대로, 순서만 섞는다(원본은 그대로)", () => {
    const src = ["a", "b", "c", "d"];
    const seq = [0.1, 0.9, 0.5];
    let i = 0;
    const out = shuffle(src, () => seq[i++ % seq.length]);
    expect([...out].sort()).toEqual(src);
    expect(src).toEqual(["a", "b", "c", "d"]);
  });

  it("0번이 A, 6개를 넘으면 오류", () => {
    expect(labelOf(0)).toBe("A");
    expect(labelOf(3)).toBe("D");
    expect(() => labelOf(6)).toThrow(CompareConfigError);
  });
});

describe("시나리오", () => {
  it("20턴 대본, 예시 대화 형식이 맞고 id로 찾는다", () => {
    expect(DEMO_SCENARIO.lines).toHaveLength(20);
    expect(DEMO_SCENARIO.lines.every((l) => l.length > 0 && l.length <= 2000)).toBe(true);
    const parsed = parseExampleDialogue(DEMO_SCENARIO.character.exampleDialogues);
    expect(parsed.map((l) => l.role)).toEqual(["user", "narrator", "char", "user", "char"]);
    expect(getScenario(DEMO_SCENARIO.id)).toBe(DEMO_SCENARIO);
    expect(getScenario("없음")).toBeNull();
    expect(getScenario("__proto__")).toBeNull();
  });
});

describe("buildLabelHistory", () => {
  const turns = [
    { turn: 2, userContent: "두 번째" },
    { turn: 1, userContent: "첫 번째" },
  ];
  const replies = [
    { turn: 1, label: "A", content: "A의 답 1" },
    { turn: 1, label: "B", content: "B의 답 1" },
    { turn: 2, label: "A", content: "  " },
  ];

  it("인트로 → 사용자 대사 → 그 후보의 답만, 턴 순서대로. 빈 답은 뺀다", () => {
    const h = buildLabelHistory(DEMO_SCENARIO, turns, replies, "A");
    expect(h.map((m) => [m.role, m.content])).toEqual([
      ["narrator", DEMO_SCENARIO.intro[0].content],
      ["character", DEMO_SCENARIO.intro[1].content],
      ["user", "첫 번째"],
      ["character", "A의 답 1"],
      ["user", "두 번째"],
    ]);
    expect(h.map((m) => m.seq)).toEqual([1, 2, 3, 4, 5]);
    expect(h[3].characterId).toBe(DEMO_SCENARIO.character.id);
  });

  it("다른 후보의 답은 섞이지 않는다", () => {
    const h = buildLabelHistory(DEMO_SCENARIO, turns, replies, "B");
    expect(h.some((m) => m.content.startsWith("A의"))).toBe(false);
    expect(h.some((m) => m.content === "B의 답 1")).toBe(true);
  });

  it("채팅과 같은 프롬프트로 조립한다(이름 치환, 마지막은 사용자 턴)", () => {
    const h = buildLabelHistory(DEMO_SCENARIO, [{ turn: 1, userContent: "안녕하세요" }], [], "A");
    const p = buildComparePrompt(DEMO_SCENARIO, h);
    expect(p.instructions).toContain("서윤하");
    expect(p.instructions).toContain("한결");
    expect(p.instructions).not.toContain("{{user}}");
    const last = p.messages.at(-1)!;
    expect(last.role).toBe("user");
    expect(String(last.content)).toContain("안녕하세요");
  });
});

describe("summarize", () => {
  const row = (over: Partial<CompareReplyRow>): CompareReplyRow => ({
    turn: 1,
    label: "A",
    model: "google:x",
    content: "답",
    error: null,
    ttftMs: 1000,
    totalMs: 2000,
    inputTokens: 1000,
    outputTokens: 100,
    cachedTokens: 0,
    score_character: null,
    score_length: null,
    score_immersion: null,
    score_speed: null,
    ...over,
  });
  const prices = { "google:x": { input: 1, output: 10 } };

  it("이름표 순서로 점수 평균·시간·토큰·비용을 낸다", () => {
    const rows = [
      row({ turn: 1, score_character: 5, score_length: 4, score_immersion: 3, score_speed: 4 }),
      row({ turn: 2, score_character: 4, ttftMs: 3000, totalMs: 4000 }),
      row({
        turn: 3,
        error: "boom",
        ttftMs: null,
        totalMs: 100,
        inputTokens: null,
        outputTokens: null,
      }),
      row({ label: "B", model: "deepseek:y", score_character: 2 }),
    ];
    const [a, b] = summarize(["google:x", "deepseek:y"], rows, prices);
    expect(a).toMatchObject({
      label: "A",
      model: "google:x",
      replies: 3,
      errors: 1,
      scores: { score_character: 4.5, score_length: 4, score_immersion: 3, score_speed: 4 },
      overall: 3.88, // (4.5 + 4 + 3 + 4) / 4 = 3.875
      avgTtftMs: 2000, // 오류 답은 시간 평균에서 뺀다
      avgTotalMs: 3000,
      inputTokens: 2000,
      outputTokens: 200,
      costUsd: 0.004, // 2000×1 + 200×10 = 4000 / 1e6
    });
    expect(b).toMatchObject({
      label: "B",
      replies: 1,
      scores: { score_character: 2, score_length: null },
    });
    expect(b.costUsd).toBeNull(); // 단가표에 없음
  });

  it("추론 정도가 붙은 후보도 모델 단가로 비용을 낸다", () => {
    const [a] = summarize(["google:x#medium", "google:x#none"], [row({})], prices);
    expect(a.costUsd).toBe(0.002); // 1000×1 + 100×10
  });

  it("점수가 없으면 null", () => {
    const [a] = summarize(["google:x", "google:z"], [], prices);
    expect(a.overall).toBeNull();
    expect(a.avgTtftMs).toBeNull();
    expect(a.costUsd).toBe(0);
  });
});

describe("summarizeChecks (M1-14)", () => {
  it("후보(이름표)마다 오류 없는 답을 턴 순서로 검사한다", () => {
    const rows = [
      { turn: 2, label: "A", content: "*고개를 듭니다.* 네.", error: null },
      { turn: 1, label: "A", content: "*책을 덮는다.* 어서 오세요.", error: null },
      { turn: 1, label: "B", content: "", error: "timeout" },
      { turn: 2, label: "B", content: '"그건 안 팝니다, 손님."', error: null },
    ];
    const [a, b] = summarizeChecks(["google:x", "google:y"], rows, {
      userName: "한결",
      charName: "서윤하",
    });
    expect(a).toMatchObject({ label: "A", model: "google:x" });
    expect(a.checks.replies).toBe(2);
    expect(a.checks.honorificNarration).toBe(1);
    expect(a.checks.examples[0]).toEqual({ turn: 2, kind: "honorific", text: "고개를 듭니다." });
    expect(b.checks.replies).toBe(1); // 오류 답은 뺀다
    expect(b.checks.repliesWithQuotes).toBe(1);
  });
});

describe("기억 블록 모양 비교 (M2 묶음 B, ~mem=)", () => {
  it("~mem= 후보를 읽고, 하나라도 있으면 기억 시나리오", async () => {
    const { parseCandidate, scenarioForCandidates } = await import("@/lib/compare/compare");
    const { MEMORY_SCENARIO } = await import("@/lib/compare/scenarios");
    expect(parseCandidate("google:gemini-3.5-flash~mem=prose").style.memory).toBe("prose");
    expect(() => parseCandidate("google:gemini-3.5-flash~mem=json")).toThrow(/mem은/);
    expect(scenarioForCandidates(["google:a", "google:b"]).id).toBe(DEMO_SCENARIO.id);
    expect(scenarioForCandidates(["google:a~mem=yaml", "google:a~mem=none"])).toBe(MEMORY_SCENARIO);
    expect(getScenario(MEMORY_SCENARIO.id)).toBe(MEMORY_SCENARIO);
  });

  it("기억 시나리오: yaml·prose는 줄거리와 블록을, none은 아무것도 넣지 않는다", async () => {
    const { MEMORY_SCENARIO } = await import("@/lib/compare/scenarios");
    const h = buildLabelHistory(
      MEMORY_SCENARIO,
      [{ turn: 1, userContent: MEMORY_SCENARIO.lines[0] }],
      [],
      "A",
    );
    const yaml = buildComparePrompt(MEMORY_SCENARIO, h, { style: { memory: "yaml" } }).instructions;
    const prose = buildComparePrompt(MEMORY_SCENARIO, h, {
      style: { memory: "prose" },
    }).instructions;
    const none = buildComparePrompt(MEMORY_SCENARIO, h, { style: { memory: "none" } }).instructions;
    expect(yaml).toContain("<줄거리>");
    expect(yaml).toContain("facts:");
    expect(yaml).toContain("활자");
    expect(prose).toContain("<줄거리>");
    expect(prose).not.toContain("facts:");
    expect(none).not.toContain("<기억>");
    // 모양을 안 적으면 지금 채팅의 모양(prose, 검수 비교 결과)
    expect(buildComparePrompt(MEMORY_SCENARIO, h).instructions).toBe(prose);
    expect(MEMORY_SCENARIO.lines).toHaveLength(8);
  });
});
