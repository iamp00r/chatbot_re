// @vitest-environment node
/**
 * 평가 하네스(M2-12) 순수 부분: 시나리오 파일 검증, 조건별 프롬프트, 채점 프롬프트, 리포트 집계, 추출 지표.
 * DB·LLM이 필요한 재생·실행은 `pnpm eval -- --fake`로 확인한다(eval/README.md).
 */
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { buildConditionPrompt } from "../../eval/lib/conditions";
import { missingSubjects, sampleEvenly } from "../../eval/lib/extract-stats";
import { buildJudgePrompt, judgeSchema } from "../../eval/lib/judge";
import { mapLimit } from "../../eval/lib/limit";
import { axisTable, pct, renderReport, type ProbeResult } from "../../eval/lib/report";
import { loadScenarios, parseScenario, scriptLines } from "../../eval/lib/scenario";
import type { PromptMessage } from "@/lib/chat/prompt-builder";
import type { MemorySource } from "@/lib/memory/retrieve";

const scenarios = loadScenarios(join(__dirname, "../../eval/scenarios"));

describe("시나리오 파일", () => {
  it("세 시나리오가 형식에 맞고 문항 6축을 모두 덮는다", () => {
    expect(scenarios.map((s) => s.id)).toEqual([
      "promise-lighthouse",
      "relation-guild",
      "detail-cafe",
    ]);
    const axes = new Set(scenarios.flatMap((s) => s.probes.map((p) => p.axis)));
    expect([...axes].sort()).toEqual(["affect", "bound", "persona", "recall", "update", "use"]);
    for (const s of scenarios) {
      expect(s.turns.length).toBeGreaterThanOrEqual(45);
      expect(scriptLines(s).length).toBe(s.turns.length * 2);
    }
  });

  it("문항 대사에 정답 낱말을 넣지 않는다(답을 암시하지 않게)", () => {
    const answers: Record<string, string[]> = {
      allergy: ["무화과", "복숭아"],
      "sea-glass": ["할머니"],
      "meteor-plan": ["유성", "전망대", "12일"],
      "key-now": ["목걸이", "서랍"],
      "father-sword": ["아버지"],
      "first-rescue": ["거미", "동굴"],
      "guild-where": ["창고", "여관"],
      "north-canyon": ["카엘"],
      "wrist-secret": ["손목"],
      "usual-order": ["유자"],
      "cat-looks": ["삼색", "귀"],
      "deadline-hint": ["공모전", "겨울 정원", "동백"],
      "monday-open": ["수요일", "휴무"],
      "new-menu": ["라벤더", "비누"],
    };
    for (const s of scenarios)
      for (const p of s.probes)
        for (const word of answers[p.id] ?? []) expect(p.ask, p.id).not.toContain(word);
  });

  it("틀린 파일은 이유와 함께 거부한다", () => {
    const base = `id: x\ntitle: t\ntheme: t\nstory: {title: t}\ncharacter: {name: c, example_dialogues: e}\npersona: {name: p}\n`;
    const turns = `turns:\n${Array.from({ length: 10 }, () => "  - {u: a, c: b}").join("\n")}\n`;
    expect(() => parseScenario(`${base}${turns}probes: []`)).toThrow();
    expect(() =>
      parseScenario(
        `${base}${turns}probes:\n  - {id: a, axis: recall, ask: q, pass: p}\n  - {id: a, axis: use, ask: q, pass: p}`,
      ),
    ).toThrow(/겹칩니다/);
    expect(() =>
      parseScenario(
        `${base}${turns}probes:\n  - {id: a, axis: recall, ask: q, pass: p, from_turn: 99}`,
      ),
    ).toThrow(/대본보다/);
  });
});

describe("조건별 프롬프트", () => {
  const base = {
    story: { title: "등대" },
    speaker: { id: "c1", name: "해온", exampleDialogues: "{{char}}: 응." },
    user: { name: "서윤" },
  };
  const history: PromptMessage[] = [
    { seq: 1, role: "user", characterId: null, content: "안녕" },
    { seq: 2, role: "character", characterId: "c1", content: "왔어." },
    { seq: 3, role: "user", characterId: null, content: "나 못 먹는 과일 뭐였지?" },
  ];
  const source: MemorySource = {
    summary: "서윤은 여름 동안 섬에 왔다.",
    speakerNodeId: "n1",
    userNodeId: "n2",
    nodes: [
      { id: "n1", kind: "character", name: "해온", aliases: [], summary: "", attributes: null },
      { id: "n2", kind: "user", name: "서윤", aliases: [], summary: "", attributes: null },
    ],
    edges: [],
    memories: [
      {
        id: "m1",
        content: "서윤은 복숭아 알레르기가 있다",
        kind: "preference",
        importance: 4,
        pinned: false,
        storyTime: null,
        sourceSeqs: [1],
        subjects: ["n2"],
        cues: ["과일", "알레르기"],
      },
    ],
  };

  it("A는 기억이 없고, B는 줄거리만, C는 줄거리와 기억을 넣는다", () => {
    const a = buildConditionPrompt("A", base, history, source);
    const b = buildConditionPrompt("B", base, history, source);
    const c = buildConditionPrompt("C", base, history, source);
    expect(a.prompt.instructions).not.toContain("<기억>");
    expect(b.prompt.instructions).toContain("서윤은 여름 동안 섬에 왔다");
    expect(b.prompt.instructions).not.toContain("복숭아");
    expect(c.prompt.instructions).toContain("서윤은 여름 동안 섬에 왔다");
    expect(c.prompt.instructions).toContain("복숭아");
    expect(c.retrieval?.memories.map((m) => m.id)).toEqual(["m1"]);
    // 대화는 셋 다 같다
    expect(b.prompt.messages).toEqual(a.prompt.messages);
    expect(c.prompt.messages).toEqual(a.prompt.messages);
  });

  it("기억 재료가 없으면 B·C도 A와 같다", () => {
    const a = buildConditionPrompt("A", base, history, null);
    expect(buildConditionPrompt("C", base, history, null).prompt).toEqual(a.prompt);
  });
});

describe("채점", () => {
  const s = scenarios[0];
  it("채점 프롬프트에 조건을 넣지 않고, 말투 문항에만 말투 카드를 넣는다", () => {
    const recall = s.probes.find((p) => p.axis === "recall")!;
    const voice = s.probes.find((p) => p.axis === "persona")!;
    const j1 = buildJudgePrompt(s, recall, "복숭아잖아.");
    expect(j1.prompt).toContain("<정답_사실>");
    expect(j1.prompt).not.toContain("<캐릭터_말투>");
    expect(j1.prompt).not.toMatch(/조건|condition/i);
    const j2 = buildJudgePrompt(s, voice, "바람 세다.");
    expect(j2.prompt).toContain(s.character.speech_style);
  });

  it("판정 스키마는 근거와 통과 여부", () => {
    expect(judgeSchema.parse({ reason: "맞음", pass: true })).toEqual({
      reason: "맞음",
      pass: true,
    });
  });
});

describe("리포트", () => {
  const r = (over: Partial<ProbeResult>): ProbeResult => ({
    scenarioId: "promise-lighthouse",
    probeId: "allergy",
    axis: "recall",
    condition: "A",
    rep: 0,
    reply: "몰라.",
    pass: false,
    reason: "틀림",
    inWindow: false,
    injected: 0,
    ...over,
  });

  it("축 × 조건 통과율을 센다(오류는 빼고)", () => {
    const results = [
      r({}),
      r({ rep: 1, pass: true }),
      r({ condition: "C", pass: true }),
      r({ condition: "C", rep: 1, error: "timeout" }),
    ];
    const t = axisTable(results);
    expect(t.recall.A).toEqual({ pass: 1, total: 2 });
    expect(t.recall.C).toEqual({ pass: 1, total: 1 });
    expect(t.all.B).toEqual({ pass: 0, total: 0 });
    expect(pct(t.recall.A)).toBe("50% (1/2)");
    expect(pct(t.all.B)).toBe("–");
  });

  it("마크다운에 점수표·오래된 사실·비용·문항 상세가 들어간다", () => {
    const md = renderReport({
      title: "평가 리포트 t",
      date: "2026-12-04",
      config: { 반복: "1회" },
      scenarios: [scenarios[0]],
      results: [r({}), r({ condition: "C", pass: true, reply: "복숭아 | 알레르기" })],
      pipelines: [],
      usage: [
        {
          purpose: "chat",
          model: "google:gemini-3.5-flash",
          calls: 2,
          inputTokens: 1_000_000,
          outputTokens: 0,
          cachedTokens: 0,
          errors: 0,
        },
      ],
    });
    expect(md).toContain("## 축 × 조건 점수");
    expect(md).toContain("## 오래된 사실");
    expect(md).toContain("$1.50");
    expect(md).toContain("#### `allergy`");
    expect(md).toContain("복숭아 \\| 알레르기"); // 표 안의 | 는 이스케이프
  });
});

describe("추출 지표·도구", () => {
  it("문장에 나오는 이름이 대상에 없으면 누락으로 센다", () => {
    const all = [
      { content: "로빈은 페나코니에서 왔다", subjects: ["로빈"] },
      { content: "페나코니는 꿈의 도시다", subjects: ["페나코니"] },
    ];
    expect(missingSubjects(all[0], all)).toEqual(["페나코니"]);
    expect(missingSubjects(all[1], all)).toEqual([]);
  });

  it("표본은 순서대로 고르게 뽑는다", () => {
    const xs = Array.from({ length: 10 }, (_, i) => i);
    expect(sampleEvenly(xs, 5)).toEqual([0, 2, 4, 6, 8]);
    expect(sampleEvenly(xs, 20)).toEqual(xs);
  });

  it("동시 실행 수를 지키고 순서를 유지한다", async () => {
    let running = 0;
    let peak = 0;
    const out = await mapLimit([5, 1, 3, 2], 2, async (x) => {
      running++;
      peak = Math.max(peak, running);
      await new Promise((res) => setTimeout(res, x));
      running--;
      return x * 10;
    });
    expect(out).toEqual([50, 10, 30, 20]);
    expect(peak).toBe(2);
  });
});
