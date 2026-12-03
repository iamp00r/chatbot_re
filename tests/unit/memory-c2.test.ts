import { describe, expect, it } from "vitest";

import { buildChatPrompt, type PromptInput } from "@/lib/chat/prompt-builder";
import {
  formatStateBlock,
  parseStateBody,
  splitReplyState,
  toReplyState,
} from "@/lib/chat/reply-state";
import { parseCueHits } from "@/lib/chat/trace";
import { extractResultSchema, type ExtractResult } from "@/lib/memory/extract-schema";
import { cleanCues, planExtraction, type PlanState } from "@/lib/memory/plan";
import { buildExtractPrompt } from "@/lib/memory/prompts/extract";
import {
  cueHitsOf,
  formatMemoryBlock,
  retrieveMemories,
  THREAD_BONUS,
  type MemorySource,
  type SourceMemory,
} from "@/lib/memory/retrieve";

/** M2 묶음 C2: 신원 카드 규칙, 미해결 일, 검색 단서(M2-17), 상태창(M2-19) */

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
) => ({ id, kind, name, aliases: [], summary: "", attributes: {}, locked: false, ...extra });

function planState(nodes: PlanState["nodes"]): PlanState {
  return {
    nodes,
    edges: [],
    memories: [],
    refs: Object.fromEntries(nodes.map((n, i) => [`N${i + 1}`, n.id])),
    targetSeqs: [7, 8],
    defaultKnowerIds: [],
  };
}

describe("신원 카드(묶음 C2): AI는 인물 칸의 빈 곳만 채운다", () => {
  it("캐릭터·나 노드는 설명·속성을 쓰지 않고 별칭만 더한다", () => {
    const plan = planExtraction(
      {
        ...empty,
        nodeUpdates: [
          {
            id: "N1",
            summary: "화를 잘 낸다",
            attributes: [{ key: "현재 상태", value: "오른팔 부상" }],
            addAliases: ["리아쨩"],
            sourceSeqs: [8],
          },
          { id: "N2", summary: "대학생", attributes: [], addAliases: [], sourceSeqs: [8] },
        ],
      },
      planState([node("ria", "리아", "character"), node("me", "하준", "user")]),
    );
    expect(plan.actions).toEqual([
      {
        type: "update_node",
        id: "ria",
        summary: null,
        attributes: {},
        addAliases: ["리아쨩"],
        sourceSeqs: [8],
      },
    ]);
    expect(plan.dropped.map((d) => d.reason)).toEqual([
      "캐릭터·나의 설명·속성은 AI가 쓰지 않음 — 별칭만 더함",
      "캐릭터·나의 설명·속성은 AI가 쓰지 않음",
    ]);
  });

  it("다른 노드는 빈 설명·없는 속성만 채우고, 있는 값은 고치지 않는다", () => {
    const doyun = node("doyun", "도윤", "npc", {
      summary: "마을 꽃집 주인",
      attributes: { 외형: "짧은 수염" },
    });
    const plan = planExtraction(
      {
        ...empty,
        nodeUpdates: [
          {
            id: "N1",
            summary: "범인일지도 모르는 남자",
            attributes: [
              { key: "외형", value: "수염을 민 얼굴" },
              { key: "나이", value: "40대" },
            ],
            addAliases: [],
            sourceSeqs: [7],
          },
          { id: "N2", summary: "마을 중앙의 탑", attributes: [], addAliases: [], sourceSeqs: [7] },
        ],
      },
      planState([doyun, node("tower", "시계탑", "place")]),
    );
    expect(plan.actions).toEqual([
      {
        type: "update_node",
        id: "doyun",
        summary: null,
        attributes: { 나이: "40대" },
        addAliases: [],
        sourceSeqs: [7],
      },
      {
        type: "update_node",
        id: "tower",
        summary: "마을 중앙의 탑",
        attributes: {},
        addAliases: [],
        sourceSeqs: [7],
      },
    ]);
  });

  it("있는 값만 고치려 하면 버린다(이유를 남긴다)", () => {
    const plan = planExtraction(
      {
        ...empty,
        nodeUpdates: [
          { id: "N1", summary: "화난 꽃집 주인", attributes: [], addAliases: [], sourceSeqs: [7] },
        ],
      },
      planState([node("doyun", "도윤", "npc", { summary: "마을 꽃집 주인" })]),
    );
    expect(plan.actions).toEqual([]);
    expect(plan.dropped).toEqual([
      { what: "노드 갱신 도윤", reason: "있는 설명·속성은 고치지 않음" },
    ]);
  });
});

describe("미해결 일·검색 단서 추출", () => {
  it("스키마가 thread 종류와 cues를 받는다", () => {
    const parsed = extractResultSchema.safeParse({
      ...empty,
      memories: [
        {
          content: "리아와 하준은 일기장을 아직 찾지 못했다",
          kind: "thread",
          importance: 4,
          subjects: ["N1"],
          knowers: null,
          replacesMemoryId: null,
          storyTime: null,
          cues: ["일기장", "창고"],
          sourceSeqs: [7],
        },
      ],
    });
    expect(parsed.success).toBe(true);
  });

  it("단서는 자르고, 같은 것은 빼고, 4개까지", () => {
    expect(cleanCues([" 고백 ", "고 백", "거절", "", "짝사랑", "비", "우산"])).toEqual([
      "고백",
      "거절",
      "짝사랑",
      "비",
    ]);
    expect(cleanCues(["아주아주아주아주아주아주아주아주긴단서입니다"])[0]).toHaveLength(20);
  });

  it("계획의 기억에 단서가 실린다", () => {
    const plan = planExtraction(
      {
        ...empty,
        memories: [
          {
            content: "리아는 작년에 선배에게 고백했다가 거절당했다",
            kind: "event",
            importance: 4,
            subjects: ["N1"],
            knowers: ["N1"],
            replacesMemoryId: null,
            storyTime: "작년",
            cues: ["고백", "거절"],
            sourceSeqs: [8],
          },
        ],
      },
      planState([node("ria", "리아", "character")]),
    );
    expect(plan.actions[0]).toMatchObject({ type: "create_memory", cues: ["고백", "거절"] });
  });

  it("추출 지시에 미해결 일·믿음·신원 카드 규칙이 있다", () => {
    const { instructions } = buildExtractPrompt({
      userName: "하준",
      userRef: "N2",
      nodes: [],
      edges: [],
      memories: [],
      messages: [{ seq: 1, speaker: "하준", role: "user", content: "안녕" }],
    });
    expect(instructions).toContain("thread(미해결 일)");
    expect(instructions).toContain("의심한다");
    expect(instructions).toContain("이미 있는 설명·속성은 고치지 않는다");
    expect(instructions).toContain("cues:");
  });
});

const SPEAKER = "n-ria";
const USER = "n-me";
const SENIOR = "n-senior";

function mem(id: string, over: Partial<SourceMemory> = {}): SourceMemory {
  return {
    id,
    content: `기억 ${id}`,
    kind: "fact",
    importance: 3,
    pinned: false,
    storyTime: null,
    sourceSeqs: [10],
    subjects: [SENIOR],
    cues: [],
    ...over,
  };
}

function source(memories: SourceMemory[]): MemorySource {
  return {
    summary: "",
    speakerNodeId: SPEAKER,
    userNodeId: USER,
    nodes: [
      {
        id: SPEAKER,
        kind: "character",
        name: "리아",
        aliases: [],
        summary: null,
        attributes: null,
      },
      { id: USER, kind: "user", name: "하준", aliases: [], summary: null, attributes: null },
      { id: SENIOR, kind: "npc", name: "선배", aliases: [], summary: null, attributes: null },
    ],
    edges: [],
    memories,
  };
}

describe("검색 단서(M2-17)", () => {
  it("이름이 안 나와도 최근 대화에 단서가 나오면 그 기억이 앞으로 온다", () => {
    const r = retrieveMemories({
      source: source([
        mem("plain", { importance: 4 }),
        mem("confess", { importance: 3, cues: ["고백", "거절"] }),
      ]),
      recentTexts: ["오늘 날씨 좋다", "내 친구가 어제 고백했는데 차였대"],
      userInput: "내 친구가 어제 고백했는데 차였대",
      currentSeq: 12,
      budget: 1000,
    });
    expect(r.memories[0].id).toBe("confess");
    expect(r.memories[0].cueHits).toEqual(["고백"]);
    expect(r.memories[1].cueHits).toEqual([]);
    expect(cueHitsOf(r)).toEqual({ confess: ["고백"] });
  });

  it("단서는 최근 3개 메시지만 본다. 한 글자 단서는 보지 않는다", () => {
    const r = retrieveMemories({
      source: source([mem("a", { cues: ["고백", "비"] })]),
      recentTexts: ["고백 얘기", "그냥", "그래서", "비가 온다"],
      userInput: "비가 온다",
      currentSeq: 12,
      budget: 1000,
    });
    expect(r.memories[0].cueHits).toEqual([]);
    expect(cueHitsOf(r)).toBeUndefined();
  });

  it("이름이 이미 언급됐으면 단서로 뽑혔다고 하지 않는다", () => {
    const r = retrieveMemories({
      source: source([mem("a", { cues: ["고백"] })]),
      recentTexts: ["선배한테 고백했대"],
      userInput: "선배한테 고백했대",
      currentSeq: 12,
      budget: 1000,
    });
    expect(r.memories[0].cueHits).toEqual([]);
  });

  it("미해결 일은 점수를 조금 더 받고, 문단에 '아직 풀리지 않은 일'로 보인다", () => {
    const src = source([
      mem("fact", { content: "선배는 서점 단골이다" }),
      mem("thread", { kind: "thread", content: "리아와 하준은 일기장을 아직 찾지 못했다" }),
    ]);
    const r = retrieveMemories({
      source: src,
      recentTexts: ["안녕"],
      userInput: "안녕",
      currentSeq: 12,
      budget: 1000,
    });
    const [first, second] = r.memories;
    expect(first.id).toBe("thread");
    expect(first.score - second.score).toBeCloseTo(THREAD_BONUS, 5);
    expect(formatMemoryBlock(r, src, "리아", "prose")).toContain(
      "리아와 하준은 일기장을 아직 찾지 못했다(아직 풀리지 않은 일).",
    );
  });

  it("로그의 단서 기록은 모양이 맞는 것만 읽는다", () => {
    expect(parseCueHits({ a: ["고백", 3, ""], b: "x", c: [] })).toEqual({ a: ["고백"] });
    expect(parseCueHits(null)).toEqual({});
  });
});

describe("상태창(M2-19)", () => {
  const raw =
    "<상태>\n시각: 저녁 7시쯤\n장소: 서점 계산대\n기분: 설렘\n속마음: 오늘은 꼭 말해야지\n</상태>\n\n*리아가 웃는다.* 어서 와.";

  it("맨 앞 블록을 떼어 상태와 본문으로 나눈다", () => {
    expect(splitReplyState(raw)).toEqual({
      state: {
        time: "저녁 7시쯤",
        place: "서점 계산대",
        mood: "설렘",
        thought: "오늘은 꼭 말해야지",
      },
      body: "*리아가 웃는다.* 어서 와.",
      pending: false,
    });
  });

  it("받는 중에는 블록이 닫힐 때까지 본문을 기다린다", () => {
    expect(splitReplyState("<", false)).toMatchObject({ body: "", pending: true });
    expect(splitReplyState("<상태>\n시각: 밤", false)).toMatchObject({ body: "", pending: true });
    expect(splitReplyState(raw.slice(0, raw.indexOf("어서")), false)).toMatchObject({
      pending: false,
      body: "*리아가 웃는다.*",
    });
  });

  it("블록이 없거나 깨졌으면 글 전체가 본문(상태 없음)", () => {
    expect(splitReplyState("그냥 답")).toEqual({ state: null, body: "그냥 답", pending: false });
    expect(splitReplyState("<상태>\n시각: 밤\n본문")).toEqual({
      state: null,
      body: "시각: 밤\n본문",
      pending: false,
    });
    // 끝에 쓴 블록도 뗀다, 모르는 항목은 무시
    expect(splitReplyState("본문\n<상태>기분: 졸림 | 날씨: 비</상태>")).toEqual({
      state: { time: null, place: null, mood: "졸림", thought: null },
      body: "본문",
      pending: false,
    });
    expect(parseStateBody("아무 말")).toBeNull();
  });

  it("DB 값 검사와 프롬프트 블록", () => {
    expect(toReplyState({ mood: "설렘", time: 3 })).toEqual({
      time: null,
      place: null,
      mood: "설렘",
      thought: null,
    });
    expect(toReplyState({})).toBeNull();
    expect(toReplyState("x")).toBeNull();
    expect(formatStateBlock({ time: "밤", place: null, mood: "졸림", thought: null })).toBe(
      "<상태>\n시각: 밤\n기분: 졸림\n</상태>",
    );
  });

  const RIA = "11111111-1111-1111-1111-111111111111";
  const state = { time: "밤", place: "서점", mood: "졸림", thought: "집에 가고 싶다" };
  const input: PromptInput = {
    story: { title: "비 오는 찻집" },
    speaker: { id: RIA, name: "리아" },
    user: { name: "하윤" },
    history: [
      { seq: 1, role: "user", characterId: null, content: "안녕" },
      { seq: 2, role: "character", characterId: RIA, content: "어서 와.", state },
      { seq: 3, role: "user", characterId: null, content: "피곤해 보여" },
    ],
  };

  it("v3은 규칙·넛지에 상태 블록을 넣고, 화자의 지난 답 앞에 그때 상태를 다시 넣는다", () => {
    const { instructions, messages } = buildChatPrompt({ ...input, promptVersion: "v3" });
    expect(instructions).toContain("<상태>\n시각: (이야기 속 지금 시각이나 때)");
    expect(messages[1]).toEqual({
      role: "assistant",
      content:
        "<상태>\n시각: 밤\n장소: 서점\n기분: 졸림\n속마음: 집에 가고 싶다\n</상태>\n\n어서 와.",
    });
    expect(String(messages.at(-1)?.content)).toContain("맨 앞에 <상태> 블록을 먼저 쓴다.");
  });

  it("v2는 상태를 넣지 않는다(비교 기준선 그대로)", () => {
    const { instructions, messages } = buildChatPrompt({ ...input, promptVersion: "v2" });
    expect(instructions).not.toContain("<상태>");
    expect(messages[1]).toEqual({ role: "assistant", content: "어서 와." });
    expect(JSON.stringify(messages)).not.toContain("<상태>");
  });
});
