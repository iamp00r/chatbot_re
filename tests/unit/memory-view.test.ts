import { describe, expect, it } from "vitest";

import { attributesToText, splitAliases, textToAttributes } from "@/components/memory/memory-forms";
import {
  countMemoryNews,
  describeProposal,
  memoryNewsText,
  type MemoryProposal,
  type MemoryView,
} from "@/lib/memory/view";

/** 기억 표(M2 묶음 C1)의 순수 함수: AI 제안 한 줄, 새 기억 알림 문구, 폼 변환 */

const base = { origin: "auto", locked: true, sourceSeqs: [3], sourceGone: false, updatedAt: "" };
const view: MemoryView = {
  extractedUptoSeq: 0,
  lastSeq: null,
  confirmedSeq: null,
  summary: "",
  summaryLocked: false,
  summaryProposal: null,
  summaryUptoSeq: 0,
  nodes: [
    {
      ...base,
      id: "n1",
      kind: "npc",
      name: "모카",
      aliases: [],
      summary: null,
      attributes: {},
      status: "active",
    },
  ],
  edges: [
    {
      ...base,
      id: "e1",
      src: "a",
      dst: "b",
      srcName: "리아",
      dstName: "하준",
      srcKind: "character",
      relation: "소꿉친구",
      description: null,
      affinity: 40,
      status: "active",
    },
  ],
  memories: [
    {
      ...base,
      id: "m1",
      content: "하준은 유자차를 좋아한다",
      kind: "preference",
      importance: 3,
      knowledge: "everyone",
      storyTime: null,
      pinned: false,
      status: "active",
      subjects: ["b"],
      knowers: [],
    },
  ],
  proposals: [],
  latestOpId: 0,
  highlightIds: [],
  lastJob: null,
};
const proposal = (p: Partial<MemoryProposal>): MemoryProposal => ({
  id: 1,
  op: "replace_memory",
  table: "memories",
  targetId: "m1",
  after: null,
  createdAt: "",
  ...p,
});

describe("describeProposal", () => {
  it("기억 바꾸기·지우기", () => {
    expect(
      describeProposal(proposal({ after: { content: "하준은 생강차를 좋아한다" } }), view),
    ).toBe('기억 바꾸기: "하준은 유자차를 좋아한다" → "하준은 생강차를 좋아한다"');
    expect(
      describeProposal(proposal({ op: "invalidate", after: { reason: "말을 바꿈" } }), view),
    ).toBe('기억 지우기: "하준은 유자차를 좋아한다" — 말을 바꿈');
  });

  it("관계 바꾸기: 호감도·설명", () => {
    expect(
      describeProposal(
        proposal({
          op: "update_edge",
          table: "mem_edges",
          targetId: "e1",
          after: { relation: "연인", affinity: 70, description: "고백함" },
        }),
        view,
      ),
    ).toBe("관계 바꾸기: 리아 → 하준 소꿉친구 → 연인(호감 +70) · 고백함");
  });

  it("인물 고치기: 설명·속성·별칭", () => {
    expect(
      describeProposal(
        proposal({
          op: "update_node",
          table: "mem_nodes",
          targetId: "n1",
          after: { summary: "찻집 고양이", attributes: { 털: "갈색" }, addAliases: ["냥이"] },
        }),
        view,
      ),
    ).toBe('모카 고치기: 설명 "찻집 고양이" · 털: 갈색 · 별칭 냥이');
  });

  it("대상이 없으면 null", () => {
    expect(describeProposal(proposal({ targetId: "없음" }), view)).toBeNull();
  });
});

describe("새 기억 알림", () => {
  it("적용된 추가·대체와 제안만 센다(무효화는 빼고)", () => {
    const news = countMemoryNews([
      { op: "add_memory", table: "memories", status: "applied" },
      { op: "supersede_memory", table: "memories", status: "applied" },
      { op: "add_edge", table: "mem_edges", status: "applied" },
      { op: "update_node", table: "mem_nodes", status: "applied" },
      { op: "replace_memory", table: "memories", status: "proposed" },
      { op: "invalidate", table: "memories", status: "applied" },
      { op: "add_memory", table: "memories", status: "reverted" },
    ]);
    expect(news).toEqual({ memories: 2, edges: 1, nodes: 1, proposals: 1 });
    expect(memoryNewsText(news)).toBe("새 기억 2개 · 관계 1개 변경 · 인물·장소 1개 · AI 제안 1개");
  });

  it("아무것도 없으면 null", () => {
    expect(memoryNewsText(countMemoryNews([]))).toBeNull();
  });
});

describe("폼 변환", () => {
  it("속성: 줄 ↔ 객체, 콜론 없는 줄은 버림", () => {
    const attrs = textToAttributes("머리: 짧은 갈색\n지금: 감기 기운: 약함\n그냥 글\n: 값");
    expect(attrs).toEqual({ 머리: "짧은 갈색", 지금: "감기 기운: 약함" });
    expect(attributesToText(attrs)).toBe("머리: 짧은 갈색\n지금: 감기 기운: 약함");
  });

  it("별칭: 쉼표로 나누고 빈 것·겹친 것 정리", () => {
    expect(splitAliases(" 리아쨩, 꽃집 딸,, 리아쨩 ")).toEqual(["리아쨩", "꽃집 딸"]);
  });
});
