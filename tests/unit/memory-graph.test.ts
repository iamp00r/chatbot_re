import { describe, expect, it } from "vitest";

import {
  coOccurrence,
  edgeHistory,
  MAX_CO_SUBJECTS,
  pairKey,
  seqRange,
} from "@/lib/memory/graph-data";
import {
  COLLIDE_RADIUS,
  layoutGraph,
  type LayoutEdge,
  type LayoutNode,
} from "@/lib/memory/graph-layout";

const dist = (a: { x: number; y: number }, b: { x: number; y: number }) =>
  Math.hypot(a.x - b.x, a.y - b.y);

/** 나 + 캐릭터 + NPC 몇 + 장소 몇, 관계는 나·캐릭터 둘레 */
function sample(n: number): { nodes: LayoutNode[]; edges: LayoutEdge[] } {
  const nodes: LayoutNode[] = [
    { id: "u", kind: "user" },
    { id: "c", kind: "character" },
  ];
  const edges: LayoutEdge[] = [
    { src: "c", dst: "u" },
    { src: "u", dst: "c" },
  ];
  for (let i = 0; i < n - 2; i++) {
    const id = `n${i}`;
    nodes.push({ id, kind: i % 3 === 0 ? "place" : "npc" });
    // 앞쪽 절반은 캐릭터와, 나머지는 바로 앞 노드와 이어진다(사슬)
    edges.push({ src: i < (n - 2) / 2 ? "c" : `n${i - 1}`, dst: id });
  }
  return { nodes, edges };
}

describe("layoutGraph (M2-9 자동 배치)", () => {
  it("빈 그래프는 빈 결과, 모든 노드에 위치가 있다", () => {
    expect(layoutGraph([], []).size).toBe(0);
    const { nodes, edges } = sample(12);
    const pos = layoutGraph(nodes, edges);
    expect(pos.size).toBe(12);
    for (const p of pos.values()) {
      expect(Number.isFinite(p.x) && Number.isFinite(p.y)).toBe(true);
    }
  });

  it("같은 입력이면 같은 결과(새로 고침해도 흔들리지 않는다)", () => {
    const { nodes, edges } = sample(30);
    expect([...layoutGraph(nodes, edges)]).toEqual([...layoutGraph(nodes, edges)]);
  });

  it("끌어 옮긴 점(layout)은 그 자리에 그대로", () => {
    const { nodes, edges } = sample(10);
    nodes[3] = { ...nodes[3], layout: { x: 500, y: -300 } };
    const pos = layoutGraph(nodes, edges);
    expect(pos.get(nodes[3].id)).toEqual({ x: 500, y: -300 });
  });

  it("점끼리 겹치지 않고, 이어진 점이 안 이어진 점보다 가깝다", () => {
    const nodes: LayoutNode[] = [
      { id: "u", kind: "user" },
      { id: "c", kind: "character" },
      { id: "cat", kind: "npc" },
      { id: "far", kind: "place" },
      { id: "far2", kind: "place" },
    ];
    const edges: LayoutEdge[] = [
      { src: "c", dst: "u" },
      { src: "c", dst: "cat" },
      { src: "far", dst: "far2" },
    ];
    const pos = layoutGraph(nodes, edges);
    const all = [...pos.values()];
    for (let i = 0; i < all.length; i++)
      for (let j = i + 1; j < all.length; j++)
        expect(dist(all[i], all[j])).toBeGreaterThan(COLLIDE_RADIUS * 1.5);
    expect(dist(pos.get("c")!, pos.get("cat")!)).toBeLessThan(
      dist(pos.get("cat")!, pos.get("far")!),
    );
  });

  it("없는 노드를 가리키는 관계·자기 자신 관계는 무시한다", () => {
    const pos = layoutGraph(
      [
        { id: "a", kind: "npc" },
        { id: "b", kind: "npc" },
      ],
      [
        { src: "a", dst: "zzz" },
        { src: "a", dst: "a" },
      ],
    );
    expect(pos.size).toBe(2);
  });

  it("노드 200개·관계 200개를 빠르게 배치한다(끊김 없음 기준)", () => {
    const { nodes, edges } = sample(200);
    const t = performance.now();
    const pos = layoutGraph(nodes, edges);
    const ms = performance.now() - t;
    expect(pos.size).toBe(200);
    // 실제로는 수십 ms. CI 기계 차이를 감안해 넉넉히
    expect(ms).toBeLessThan(1500);
  });
});

describe("layoutGraph — 같은 기억에 함께 나온 연한 선", () => {
  it("약한 선(weight)도 이어진 두 점을 끌어당긴다", () => {
    const { nodes, edges } = sample(20);
    nodes.push({ id: "tower", kind: "place" });
    const without = layoutGraph(nodes, edges);
    const withCo = layoutGraph(nodes, [...edges, { src: "n15", dst: "tower", weight: 0.25 }]);
    expect(dist(withCo.get("n15")!, withCo.get("tower")!)).toBeLessThan(
      dist(without.get("n15")!, without.get("tower")!),
    );
  });
});

describe("coOccurrence (같은 기억에 함께 나온 짝)", () => {
  const ids = new Set(["c", "u", "tower", "cat", "ring"]);
  it("유효한 기억만, 짝마다 기억 수를 센다(많은 순)", () => {
    const pairs = coOccurrence(
      [
        { id: "m1", status: "active", subjects: ["c", "tower", "cat"] },
        { id: "m2", status: "active", subjects: ["tower", "c", "c"] },
        { id: "m3", status: "invalidated", subjects: ["c", "ring"] },
        { id: "m4", status: "active", subjects: ["u"] },
        { id: "m5", status: "active", subjects: ["c", "gone"] },
      ],
      ids,
    );
    expect(pairs).toEqual([
      { a: "c", b: "tower", count: 2, memoryIds: ["m1", "m2"] },
      { a: "c", b: "cat", count: 1, memoryIds: ["m1"] },
      { a: "cat", b: "tower", count: 1, memoryIds: ["m1"] },
    ]);
  });
  it(`대상이 ${MAX_CO_SUBJECTS}개를 넘는 기억은 뺀다`, () => {
    const many = Array.from({ length: MAX_CO_SUBJECTS + 1 }, (_, i) => `n${i}`);
    expect(coOccurrence([{ id: "m", status: "active", subjects: many }], new Set(many))).toEqual(
      [],
    );
  });
  it("pairKey는 순서와 무관", () => {
    expect(pairKey("b", "a")).toBe(pairKey("a", "b"));
  });
});

describe("edgeHistory (관계 변화 이력)", () => {
  const e = (id: string, status: string, supersededBy: string | null = null) => ({
    id,
    status,
    supersededBy,
  });
  it("대체 사슬을 오래된 것부터, 무효(되감기)는 넣지 않는다", () => {
    const edges = [
      e("now", "active"),
      e("mid", "superseded", "now"),
      e("old", "superseded", "mid"),
      e("undone", "invalidated", "now"),
      e("other", "active"),
    ];
    expect(edgeHistory(edges, "now").map((x) => x.id)).toEqual(["old", "mid"]);
    expect(edgeHistory(edges, "other")).toEqual([]);
  });
  it("고리가 있어도 멈춘다", () => {
    const edges = [e("a", "superseded", "b"), e("b", "superseded", "a")];
    expect(edgeHistory(edges, "a").map((x) => x.id)).toEqual(["b"]);
  });
  it("seqRange", () => {
    expect(seqRange(1, 3)).toBe("1~3번 메시지");
    expect(seqRange(3, 3)).toBe("3번 메시지");
    expect(seqRange(3, null)).toBe("3번 메시지부터");
    expect(seqRange(null, null)).toBe("");
  });
});
