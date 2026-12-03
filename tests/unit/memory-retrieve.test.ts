import { describe, expect, it } from "vitest";

import { estimateTokens } from "@/lib/llm/tokens";
import { MEMORY_SCENARIO } from "@/lib/compare/scenarios";
import {
  formatMemoryBlock,
  parseMemorySource,
  retrieveMemories,
  type MemorySource,
  type SourceMemory,
} from "@/lib/memory/retrieve";

const SPEAKER = "n-speaker";
const USER = "n-user";
const CAT = "n-cat";

function memory(id: string, over: Partial<SourceMemory> = {}): SourceMemory {
  return {
    id,
    content: `기억 ${id}`,
    kind: "fact",
    importance: 3,
    pinned: false,
    storyTime: null,
    sourceSeqs: [10],
    subjects: [USER],
    cues: [],
    ...over,
  };
}

function source(over: Partial<MemorySource> = {}): MemorySource {
  return {
    summary: "",
    speakerNodeId: SPEAKER,
    userNodeId: USER,
    nodes: [
      { id: SPEAKER, kind: "character", name: "리아", aliases: [], summary: "", attributes: null },
      { id: USER, kind: "user", name: "하준", aliases: [], summary: "", attributes: null },
      {
        id: CAT,
        kind: "npc",
        name: "활자",
        aliases: ["고양이"],
        summary: "회색 고양이",
        attributes: { 나이: "7살" },
      },
    ],
    edges: [],
    memories: [],
    ...over,
  };
}

describe("기억 검색 (명세 §6.3)", () => {
  it("점수: 중요도·언급·최근성 순으로 고른다", () => {
    const r = retrieveMemories({
      source: source({
        memories: [
          memory("low", { importance: 1, sourceSeqs: [1] }),
          memory("cat", { importance: 4, subjects: [CAT], sourceSeqs: [5] }),
          memory("big", { importance: 5, sourceSeqs: [90] }),
        ],
      }),
      recentTexts: ["오늘 고양이는 어디 갔어?"],
      userInput: "오늘 고양이는 어디 갔어?",
      currentSeq: 100,
    });
    // cat: 0.4·0.8 + 0.35·1(언급) + 0.15·0.62 = 0.76 > big: 0.4·1 + 0.35·0.5(나만의 기억) + 0.15·0.95 = 0.72 > low
    expect(r.memories.map((m) => m.id)).toEqual(["cat", "big", "low"]);
    // 언급된 노드의 요약·속성
    expect(r.nodes.map((n) => n.id)).toEqual([CAT]);
  });

  it("고정(pinned) 기억은 점수와 상관없이 먼저", () => {
    const r = retrieveMemories({
      source: source({
        memories: [memory("a", { importance: 5 }), memory("pin", { importance: 1, pinned: true })],
      }),
      recentTexts: [],
      userInput: "",
      currentSeq: 20,
    });
    expect(r.memories[0].id).toBe("pin");
  });

  it("관계: 화자에 걸린 것만, 화자↔사용자 먼저", () => {
    const r = retrieveMemories({
      source: source({
        edges: [
          { id: "e-cat", src: SPEAKER, dst: CAT, relation: "주인", description: "", affinity: 90 },
          { id: "e-none", src: USER, dst: CAT, relation: "좋아함", description: "", affinity: 50 },
          {
            id: "e-user",
            src: SPEAKER,
            dst: USER,
            relation: "친구",
            description: "",
            affinity: 10,
          },
        ],
      }),
      recentTexts: [],
      userInput: "",
      currentSeq: 1,
    });
    // 사용자→고양이(npc)는 화자와 상관없고 상대가 등장 캐릭터도 아니라 빠진다
    expect(r.edges.map((e) => e.id)).toEqual(["e-user", "e-cat"]);
  });

  it("예산을 넘지 않는다(인수 조건) — 넘는 항목은 건너뛰고, 블록 글도 예산 안", () => {
    const many = Array.from({ length: 80 }, (_, i) =>
      memory(`m${i}`, { content: `리아와 하준이 함께 겪은 일 번호 ${i}: ${"가".repeat(40)}` }),
    );
    const s = source({ memories: many });
    for (const budget of [100, 300, 1200]) {
      const r = retrieveMemories({
        source: s,
        recentTexts: [],
        userInput: "",
        currentSeq: 20,
        budget,
      });
      expect(r.tokens).toBeLessThanOrEqual(budget);
      for (const format of ["yaml", "prose"] as const) {
        const block = formatMemoryBlock(r, s, "리아", format) ?? "";
        expect(estimateTokens(block)).toBeLessThanOrEqual(budget);
      }
      expect(r.memories.length).toBeLessThan(80);
    }
  });

  it("기억이 없으면 블록도 없다", () => {
    const s = source({ nodes: [] });
    const r = retrieveMemories({
      source: s,
      recentTexts: ["안녕"],
      userInput: "안녕",
      currentSeq: 3,
    });
    expect(formatMemoryBlock(r, s, "리아")).toBeNull();
  });

  it("YAML 모양(명세 §6.4)과 자연어 문단 모양", () => {
    const s = source({
      edges: [
        {
          id: "e1",
          src: SPEAKER,
          dst: USER,
          relation: "소꿉친구",
          description: "약속을 기억함",
          affinity: 60,
        },
      ],
      memories: [
        memory("p", {
          kind: "promise",
          importance: 5,
          content: "리아와 하준은 시계탑에서 만나기로 했다",
          storyTime: "축제 이틀 전",
        }),
      ],
    });
    const r = retrieveMemories({
      source: s,
      recentTexts: ["고양이"],
      userInput: "",
      currentSeq: 12,
    });
    expect(formatMemoryBlock(r, s, "리아", "yaml")).toBe(
      [
        "# 리아가 알고 있는 것 (리아의 관점)",
        "relationships:",
        "  - 리아 → 하준(사용자): 소꿉친구, 호감 +60 · 약속을 기억함",
        "facts:",
        "  - [약속·5] 리아와 하준은 시계탑에서 만나기로 했다 (축제 이틀 전)",
        "entities:",
        "  - 활자: 회색 고양이 / 나이 7살",
      ].join("\n"),
    );
    // 채팅 기본은 문단(검수 비교 결과)
    const prose = formatMemoryBlock(r, s, "리아")!;
    expect(prose).toContain("리아에게 하준(사용자)은(는) 소꿉친구이다. 호감도는 +60.");
    expect(prose).toContain("리아와 하준은 시계탑에서 만나기로 했다(축제 이틀 전).");
    expect(prose).not.toContain("relationships:");
  });

  it("DB 결과(jsonb)를 읽는다 — 모양이 틀리면 빈 재료", () => {
    expect(parseMemorySource(null).memories).toEqual([]);
    const p = parseMemorySource({
      summary: "줄거리",
      speakerNodeId: "a",
      userNodeId: "b",
      nodes: [
        {
          id: "a",
          kind: "character",
          name: "리아",
          aliases: ["리"],
          summary: null,
          attributes: {},
        },
      ],
      edges: [{ id: "e", src: "a", dst: "b", relation: "친구", description: null, affinity: 3 }],
      memories: [
        {
          id: "m",
          content: "x",
          kind: "fact",
          importance: 4,
          pinned: true,
          storyTime: null,
          sourceSeqs: [3, 5],
          subjects: ["a"],
        },
      ],
    });
    expect(p.summary).toBe("줄거리");
    expect(p.memories[0]).toMatchObject({ pinned: true, sourceSeqs: [3, 5], importance: 4 });
    expect(p.edges[0].affinity).toBe(3);
  });

  it("비교 시나리오 기억: 대사마다 관련 기억이 앞에 온다", () => {
    const s = MEMORY_SCENARIO.memory!;
    const ask = (text: string) =>
      retrieveMemories({
        source: s,
        recentTexts: [text],
        userInput: text,
        currentSeq: 90,
        budget: 200,
      });
    expect(ask("고양이 이름이 뭐였더라?").memories.map((m) => m.content)).toContain(
      "느린서가의 고양이 이름은 활자이다",
    );
    expect(ask("그 만년필 아직도 못 찾았어요").memories[0].content).toContain("만년필");
  });
});
