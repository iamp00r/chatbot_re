import { describe, expect, it } from "vitest";

import { attributesToText, splitAliases, textToAttributes } from "@/components/memory/memory-forms";
import { countMemoryNews, memoryNewsText } from "@/lib/memory/view";

/** 기억 표(M2 묶음 C1)의 순수 함수: 새 기억 알림 문구, 폼 변환 */

describe("새 기억 알림", () => {
  it("적용된 추가·대체만 센다(무효화·예전 제안·되돌린 것은 빼고)", () => {
    const news = countMemoryNews([
      { op: "add_memory", table: "memories", status: "applied" },
      { op: "supersede_memory", table: "memories", status: "applied" },
      { op: "add_edge", table: "mem_edges", status: "applied" },
      { op: "update_node", table: "mem_nodes", status: "applied" },
      { op: "replace_memory", table: "memories", status: "proposed" },
      { op: "invalidate", table: "memories", status: "applied" },
      { op: "add_memory", table: "memories", status: "reverted" },
    ]);
    expect(news).toEqual({ memories: 2, edges: 1, nodes: 1 });
    expect(memoryNewsText(news)).toBe("새 기억 2개 · 관계 1개 변경 · 인물·장소 1개");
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
