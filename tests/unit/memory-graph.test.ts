import { describe, expect, it } from "vitest";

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
