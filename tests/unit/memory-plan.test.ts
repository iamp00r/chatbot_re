import { describe, expect, it } from "vitest";

import { extractResultSchema, type ExtractResult } from "@/lib/memory/extract-schema";
import { planExtraction, type PlanState } from "@/lib/memory/plan";
import { buildExtractPrompt } from "@/lib/memory/prompts/extract";
import { selectPromptContext, type RoomMemoryState } from "@/lib/memory/store";
import { nameKey, similarity } from "@/lib/memory/trigram";

const empty: ExtractResult = {
  newNodes: [],
  nodeUpdates: [],
  relations: [],
  memories: [],
  invalidations: [],
};

const node = (
  id: string,
  name: string,
  kind = "npc",
  extra: Partial<PlanState["nodes"][number]> = {},
) => ({
  id,
  kind,
  name,
  aliases: [],
  summary: "",
  attributes: {},
  locked: false,
  ...extra,
});

function state(over: Partial<PlanState> = {}): PlanState {
  return {
    nodes: [node("ria", "리아", "character"), node("me", "하준", "user"), node("doyun", "도윤")],
    edges: [
      {
        id: "e1",
        src: "ria",
        dst: "me",
        relation: "소꿉친구",
        description: "",
        affinity: 60,
        locked: false,
      },
    ],
    memories: [{ id: "m1", content: "리아는 꽃집 딸이다", locked: false }],
    refs: { N1: "ria", N2: "me", N3: "doyun", E1: "e1", M1: "m1" },
    targetSeqs: [7, 8, 9, 10, 11, 12],
    defaultKnowerIds: ["ria", "me"],
    ...over,
  };
}

describe("trigram", () => {
  it("pg_trgm처럼 계산한다", () => {
    expect(similarity("word", "word")).toBe(1);
    expect(similarity("word", "two words")).toBeCloseTo(4 / 11, 5); // pg_trgm: 0.36363637
    expect(similarity("리아", "리아쨩")).toBeCloseTo(0.4, 5); // pg_trgm: 0.4
    expect(similarity("", "x")).toBe(0);
    expect(nameKey(" 리 아 ")).toBe("리아");
  });
});

describe("planExtraction", () => {
  it("없는 참조는 버리고, 근거 seq는 대상 메시지로 거른다", () => {
    const plan = planExtraction(
      {
        ...empty,
        relations: [
          {
            src: "N9",
            dst: "N1",
            relation: "적",
            description: "",
            affinity: -10,
            replacesEdgeId: null,
            sourceSeqs: [8],
          },
        ],
        memories: [
          {
            content: "도윤은 검을 숨겼다",
            kind: "secret",
            importance: 9,
            subjects: ["N3", "Z1"],
            knowers: ["N3"],
            replacesMemoryId: null,
            storyTime: null,
            cues: [],
            sourceSeqs: [3, 9],
          },
        ],
        invalidations: [{ target: "M9", reason: "x" }],
      },
      state(),
    );
    expect(plan.actions).toEqual([
      {
        type: "create_memory",
        content: "도윤은 검을 숨겼다",
        kind: "secret",
        importance: 5, // 1~5로
        knowledge: "scoped",
        subjects: [{ id: "doyun" }],
        knowers: [{ id: "doyun" }],
        storyTime: null,
        cues: [],
        supersedes: null,
        sourceSeqs: [9],
      },
    ]);
    expect(plan.dropped.map((d) => d.reason)).toEqual(["없는 노드", "없는 항목"]);
  });

  it("새 노드는 이름·별칭이 겹치면 기존 노드로 잇고, 사람이 아닌 노드는 아는 사람에서 뺀다", () => {
    const plan = planExtraction(
      {
        ...empty,
        newNodes: [
          { tempId: "new1", kind: "npc", name: "도 윤", aliases: [], summary: "", sourceSeqs: [7] },
          {
            tempId: "new2",
            kind: "place",
            name: "시계탑",
            aliases: ["탑"],
            summary: "마을 중앙",
            sourceSeqs: [8],
          },
        ],
        memories: [
          {
            content: "도윤은 시계탑 열쇠를 가졌다",
            kind: "fact",
            importance: 3,
            subjects: ["new1", "new2"],
            knowers: ["new1", "new2"],
            replacesMemoryId: null,
            storyTime: null,
            cues: [],
            sourceSeqs: [8],
          },
        ],
      },
      state(),
    );
    expect(plan.actions[0]).toMatchObject({ type: "create_node", temp: "new2", name: "시계탑" });
    expect(plan.actions[1]).toMatchObject({
      type: "create_memory",
      subjects: [{ id: "doyun" }, { temp: "new2" }],
      knowers: [{ id: "doyun" }],
    });
  });

  it("호감도는 한 번에 ±20, 관계 이름이 바뀐 대체는 예외, 나 → 캐릭터는 숫자 없음", () => {
    const up = planExtraction(
      {
        ...empty,
        relations: [
          {
            src: "N1",
            dst: "N2",
            relation: "소꿉친구",
            description: "",
            affinity: 100,
            replacesEdgeId: null,
            sourceSeqs: [8],
          },
        ],
      },
      state(),
    );
    expect(up.actions).toEqual([
      expect.objectContaining({ type: "create_edge", affinity: 80, supersedes: "e1" }),
    ]);
    // 관계 이름이 같으면 replacesEdgeId가 있어도 한도
    const fake = planExtraction(
      {
        ...empty,
        relations: [
          {
            src: "N1",
            dst: "N2",
            relation: "소꿉친구",
            description: "",
            affinity: -100,
            replacesEdgeId: "E1",
            sourceSeqs: [8],
          },
        ],
      },
      state(),
    );
    expect(fake.actions[0]).toMatchObject({ affinity: 40 });
    const changed = planExtraction(
      {
        ...empty,
        relations: [
          {
            src: "N1",
            dst: "N2",
            relation: "원수",
            description: "배신당함",
            affinity: -100,
            replacesEdgeId: "E1",
            sourceSeqs: [8],
          },
        ],
      },
      state(),
    );
    expect(changed.actions[0]).toMatchObject({ affinity: -100, supersedes: "e1" });
    const mine = planExtraction(
      {
        ...empty,
        relations: [
          {
            src: "N2",
            dst: "N1",
            relation: "짝사랑",
            description: "",
            affinity: 90,
            replacesEdgeId: null,
            sourceSeqs: [8],
          },
        ],
      },
      state(),
    );
    expect(mine.actions[0]).toMatchObject({ affinity: null, supersedes: null });
  });

  it("기존과 같은 관계·같은 기억은 만들지 않는다", () => {
    const plan = planExtraction(
      {
        ...empty,
        relations: [
          {
            src: "N1",
            dst: "N2",
            relation: "소꿉친구",
            description: "",
            affinity: 60,
            replacesEdgeId: null,
            sourceSeqs: [8],
          },
        ],
        memories: [
          {
            content: "리아는 꽃집 딸이다.",
            kind: "fact",
            importance: 3,
            subjects: ["N1"],
            knowers: null,
            replacesMemoryId: null,
            storyTime: null,
            cues: [],
            sourceSeqs: [8],
          },
        ],
      },
      state(),
    );
    expect(plan.actions).toEqual([]);
    expect(plan.dropped.map((d) => d.reason)).toEqual(["기존 관계와 같음", "같은 기억이 있음"]);
  });

  it("잠긴 항목을 바꾸려 하면 버린다(제안도 없음)", () => {
    const locked = state({
      edges: [
        {
          id: "e1",
          src: "ria",
          dst: "me",
          relation: "소꿉친구",
          description: "",
          affinity: 60,
          locked: true,
        },
      ],
      memories: [{ id: "m1", content: "리아는 꽃집 딸이다", locked: true }],
      nodes: [
        node("ria", "리아", "character"),
        node("me", "하준", "user"),
        node("doyun", "도윤", "npc", { locked: true }),
      ],
    });
    const plan = planExtraction(
      {
        ...empty,
        nodeUpdates: [
          { id: "N3", summary: "빵집 주인", attributes: [], addAliases: [], sourceSeqs: [8] },
        ],
        relations: [
          {
            src: "N1",
            dst: "N2",
            relation: "소꿉친구",
            description: "",
            affinity: 70,
            replacesEdgeId: null,
            sourceSeqs: [8],
          },
        ],
        memories: [
          {
            content: "리아는 빵집 딸이다",
            kind: "fact",
            importance: 3,
            subjects: ["N1"],
            knowers: null,
            replacesMemoryId: "M1",
            storyTime: null,
            cues: [],
            sourceSeqs: [8],
          },
        ],
        invalidations: [{ target: "M1", reason: "틀림" }],
      },
      locked,
    );
    expect(plan.actions).toEqual([]);
    expect(plan.dropped.filter((d) => d.reason.startsWith("잠긴 항목"))).toHaveLength(4);
  });

  it("대체와 무효화가 같은 대상을 가리키면 대체만", () => {
    const plan = planExtraction(
      {
        ...empty,
        memories: [
          {
            content: "리아는 빵집 딸이 되었다",
            kind: "status",
            importance: 4,
            subjects: ["N1"],
            knowers: null,
            replacesMemoryId: "M1",
            storyTime: null,
            cues: [],
            sourceSeqs: [9],
          },
        ],
        invalidations: [{ target: "M1", reason: "바뀜" }],
      },
      state(),
    );
    expect(plan.actions).toEqual([
      expect.objectContaining({ type: "create_memory", supersedes: "m1", knowledge: "everyone" }),
    ]);
  });

  it("길이를 자르고 25개까지만", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({
      content: `${"가".repeat(250)} ${i}번째 서로 다른 기억 ${"나다라마바사".repeat(i % 7)}${i}`,
      kind: "fact" as const,
      importance: 3,
      subjects: ["N1"],
      knowers: null,
      replacesMemoryId: null,
      storyTime: null,
      cues: [],
      sourceSeqs: [8],
    }));
    const plan = planExtraction({ ...empty, memories: many }, state());
    const created = plan.actions.filter((a) => a.type === "create_memory");
    expect(created.length).toBeLessThanOrEqual(25);
    for (const a of created)
      if (a.type === "create_memory") expect([...a.content].length).toBeLessThanOrEqual(200);
  });
});

describe("추출 스키마·프롬프트", () => {
  it("스키마는 빈 결과를 받는다", () => {
    expect(extractResultSchema.safeParse(empty).success).toBe(true);
    expect(extractResultSchema.safeParse({ ...empty, memories: [{}] }).success).toBe(false);
  });

  it("방 상태에서 짧은 참조를 붙이고 언급된 노드·관련 기억을 고른다", () => {
    const room: RoomMemoryState = {
      nodes: [
        { ...node("ria", "리아", "character"), characterId: "c1", createdAt: "1" },
        { ...node("me", "하준", "user", { locked: true }), characterId: null, createdAt: "2" },
        { ...node("old", "옛 마을"), characterId: null, createdAt: "3" },
        {
          ...node("doyun", "도윤", "npc", { aliases: ["검사"] }),
          characterId: null,
          createdAt: "4",
        },
      ],
      edges: [
        {
          id: "e1",
          src: "ria",
          dst: "me",
          relation: "소꿉친구",
          description: "",
          affinity: 60,
          locked: false,
          createdAt: "1",
        },
      ],
      memories: [
        {
          id: "m1",
          content: "옛 마을은 불탔다",
          locked: false,
          kind: "event",
          importance: 5,
          subjectIds: ["old"],
          updatedAt: "1",
        },
        {
          id: "m2",
          content: "검사 도윤은 왼손잡이다",
          locked: false,
          kind: "fact",
          importance: 3,
          subjectIds: ["doyun"],
          updatedAt: "2",
        },
      ],
      defaultKnowerIds: ["ria", "me"],
      userNodeId: "me",
    };
    const { input, refs } = selectPromptContext(
      room,
      [{ seq: 7, role: "character", speaker: "리아", content: "그 검사가 또 왔어." }],
      "하준",
    );
    expect(input.nodes.map((n) => `${n.ref}:${n.name}`)).toEqual([
      "N1:리아",
      "N2:하준",
      "N3:도윤",
      "N4:옛 마을",
    ]);
    expect(refs).toMatchObject({ N3: "doyun", E1: "e1", M1: "m2" });
    expect(input.memories).toHaveLength(1); // 언급된 도윤에 관한 것만
    expect(input.userRef).toBe("N2");

    const prompt = buildExtractPrompt(input);
    expect(prompt.prompt).toContain("- N2 하준 (사용자) [잠김]");
    expect(prompt.prompt).toContain("- E1 N1(리아) → N2(하준): 소꿉친구, 호감 +60");
    expect(prompt.prompt).toContain("[seq 7] 리아: 그 검사가 또 왔어.");
    expect(prompt.instructions).toContain("src가 사용자면 affinity는 null");
  });
});
