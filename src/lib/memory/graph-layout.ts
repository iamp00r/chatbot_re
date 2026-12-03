import {
  forceCollide,
  forceLink,
  forceManyBody,
  forceSimulation,
  forceX,
  forceY,
  type SimulationLinkDatum,
  type SimulationNodeDatum,
} from "d3-force";

/**
 * 기억 그래프(M2-9, 묶음 D)의 자동 배치 — 순수 함수(화면·테스트가 같이 쓴다).
 * 옵시디언 그래프처럼 힘으로 퍼뜨린다(d3-force): 관계로 이어진 점은 서로 당기고, 모든 점은 서로 밀어낸다.
 * - 사용자가 끌어 옮긴 점(layout이 있는 점)은 그 자리에 고정하고, 나머지만 그 둘레에 놓인다.
 * - 같은 입력이면 같은 결과(난수 대신 고정 씨앗) — 새로 고침해도 그림이 흔들리지 않는다.
 * - 시작 위치: 나(사용자)는 가운데, 나머지는 해바라기씨 모양(phyllotaxis)으로 고르게 — 겹친 점이 없어야
 *   힘 계산이 안정적이다.
 */

export type LayoutNode = { id: string; kind: string; layout?: { x: number; y: number } | null };
export type LayoutEdge = { src: string; dst: string };
export type Point = { x: number; y: number };

/** 관계로 이어진 두 점의 거리(px) */
export const LINK_DISTANCE = 170;
/** 점끼리 밀어내는 힘(음수) */
export const CHARGE = -600;
/** 점 하나가 차지하는 반지름(이름표 포함, 겹침 방지) */
export const COLLIDE_RADIUS = 62;
/** 계산 횟수. 노드 200개에서 수십 ms(단위 테스트로 잰다) */
export const TICKS = 300;

type SimNode = SimulationNodeDatum & { id: string };

/** 고정 씨앗 난수(LCG) — d3-force가 겹친 점을 떼어 놓을 때 쓰는 난수도 매번 같게 */
function seeded(seed = 42): () => number {
  let s = seed >>> 0;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

export function layoutGraph(nodes: LayoutNode[], edges: LayoutEdge[]): Map<string, Point> {
  const out = new Map<string, Point>();
  if (nodes.length === 0) return out;

  const fixed = nodes.filter((n) => n.layout);
  // 고정된 점이 있으면 그 무게중심 둘레에서 시작한다
  const cx = fixed.length ? fixed.reduce((a, n) => a + n.layout!.x, 0) / fixed.length : 0;
  const cy = fixed.length ? fixed.reduce((a, n) => a + n.layout!.y, 0) / fixed.length : 0;

  // 나 → 캐릭터 → 나머지 순으로 안쪽부터
  const rank = (k: string) => (k === "user" ? 0 : k === "character" ? 1 : 2);
  const free = nodes.filter((n) => !n.layout).sort((a, b) => rank(a.kind) - rank(b.kind));
  const start = new Map<string, Point>();
  free.forEach((n, i) => {
    if (i === 0 && n.kind === "user" && !fixed.length) {
      start.set(n.id, { x: 0, y: 0 });
      return;
    }
    const r = COLLIDE_RADIUS * 1.6 * Math.sqrt(i + 0.5);
    start.set(n.id, { x: cx + r * Math.cos(i * GOLDEN), y: cy + r * Math.sin(i * GOLDEN) });
  });

  const sim: SimNode[] = nodes.map((n) =>
    n.layout
      ? { id: n.id, x: n.layout.x, y: n.layout.y, fx: n.layout.x, fy: n.layout.y }
      : { id: n.id, ...start.get(n.id)! },
  );
  const ids = new Set(nodes.map((n) => n.id));
  const links: SimulationLinkDatum<SimNode>[] = edges
    .filter((e) => e.src !== e.dst && ids.has(e.src) && ids.has(e.dst))
    .map((e) => ({ source: e.src, target: e.dst }));

  const simulation = forceSimulation(sim)
    .randomSource(seeded())
    .force(
      "link",
      forceLink<SimNode, SimulationLinkDatum<SimNode>>(links)
        .id((d) => d.id)
        .distance(LINK_DISTANCE),
    )
    .force("charge", forceManyBody<SimNode>().strength(CHARGE).distanceMax(500))
    .force("collide", forceCollide<SimNode>(COLLIDE_RADIUS))
    // 이어지지 않은 점이 멀리 날아가지 않게 가운데로 약하게
    .force("x", forceX<SimNode>(cx).strength(0.08))
    .force("y", forceY<SimNode>(cy).strength(0.08))
    .stop();
  simulation.tick(TICKS);

  for (const n of sim) {
    out.set(n.id, { x: Math.round((n.x ?? 0) * 10) / 10, y: Math.round((n.y ?? 0) * 10) / 10 });
  }
  return out;
}
