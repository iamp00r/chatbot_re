"use client";

import "@xyflow/react/dist/style.css";

import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useInternalNode,
  useNodesState,
  type Edge,
  type EdgeProps,
  type Node,
  type NodeProps,
} from "@xyflow/react";
import { LockIcon, PencilIcon, XIcon } from "lucide-react";
import { useMemo, useState, useTransition } from "react";

import { saveNodeLayout } from "@/app/rooms/memory-actions";
import { Button } from "@/components/ui/button";
import { layoutGraph } from "@/lib/memory/graph-layout";
import {
  formatAffinity,
  MEMORY_KIND_LABEL,
  NODE_KIND_LABEL,
  type MemoryView,
  type MemoryViewNode,
} from "@/lib/memory/view";
import { cn } from "@/lib/utils";

import { NodeForm, type NodeFormValue } from "./memory-forms";

/**
 * 기억 그래프(M2-9, 묶음 D): 채팅방의 인물·장소(점)와 관계(선)를 옵시디언처럼 한눈에.
 * - 점 = 활성 노드(종류별 색), 선 = 활성 관계(화살표 방향, 관계 이름·호감도 라벨). 기억은 점을 누르면 옆 패널에.
 * - 처음 배치는 `layoutGraph`(d3-force). 끌어 옮긴 위치는 `mem_nodes.layout`에 저장(잠그지 않음) — 다음에도 그 자리.
 * - 패널에서 인물·장소를 고치면 표와 같이 잠긴다(같은 저장 함수).
 */

const NODE_SIZE = 44;

export const NODE_COLOR: Record<string, string> = {
  character: "bg-violet-500",
  user: "bg-sky-500",
  npc: "bg-amber-500",
  place: "bg-emerald-500",
  item: "bg-orange-500",
  event: "bg-rose-500",
  group: "bg-teal-500",
  concept: "bg-slate-500",
};

type PersonData = { name: string; kind: string; locked: boolean };
type PersonNode = Node<PersonData, "person">;
type RelData = { label: string; offset: number };
type RelEdge = Edge<RelData, "rel">;

function PersonNodeView({ data, selected }: NodeProps<PersonNode>) {
  const initial = [...data.name][0] ?? "?";
  return (
    <div className="relative" style={{ width: NODE_SIZE, height: NODE_SIZE }}>
      {/* 선은 점의 가운데끼리 이어 그리므로(RelEdgeView) 손잡이는 보이지 않게 가운데에 둔다 */}
      <Handle
        type="target"
        position={Position.Top}
        className="graph-handle"
        isConnectable={false}
      />
      <Handle
        type="source"
        position={Position.Top}
        className="graph-handle"
        isConnectable={false}
      />
      <div
        className={cn(
          "flex size-full items-center justify-center rounded-full text-base font-semibold text-white shadow-sm",
          NODE_COLOR[data.kind] ?? "bg-slate-500",
          selected && "ring-4 ring-ring/50",
        )}
      >
        {initial}
      </div>
      <div className="pointer-events-none absolute top-full left-1/2 mt-1 flex -translate-x-1/2 items-center gap-0.5 rounded bg-background/80 px-1 text-xs whitespace-nowrap">
        {data.name}
        {data.locked && <LockIcon className="size-3 text-muted-foreground" aria-label="잠김" />}
      </div>
    </div>
  );
}

/** 점 가운데 → 가운데 직선. 서로 반대 방향 관계가 둘 다 있으면 옆으로 조금 벌린다. 화살표는 원 테두리에서 멈춘다 */
function RelEdgeView({ id, source, target, data, markerEnd, style }: EdgeProps<RelEdge>) {
  const s = useInternalNode(source);
  const t = useInternalNode(target);
  if (!s || !t) return null;
  const center = (n: NonNullable<typeof s>) => ({
    x: n.internals.positionAbsolute.x + (n.measured.width ?? NODE_SIZE) / 2,
    y: n.internals.positionAbsolute.y + (n.measured.height ?? NODE_SIZE) / 2,
  });
  const a = center(s);
  const b = center(t);
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len = Math.hypot(dx, dy) || 1;
  const ux = dx / len;
  const uy = dy / len;
  const off = data?.offset ?? 0;
  const ox = -uy * off;
  const oy = ux * off;
  const r = NODE_SIZE / 2 + 3;
  const sx = a.x + ux * r + ox;
  const sy = a.y + uy * r + oy;
  const tx = b.x - ux * r + ox;
  const ty = b.y - uy * r + oy;
  const path = `M ${sx},${sy} L ${tx},${ty}`;
  const lx = (sx + tx) / 2 + ox * 0.6;
  const ly = (sy + ty) / 2 + oy * 0.6;
  return (
    <>
      <BaseEdge id={id} path={path} markerEnd={markerEnd} style={style} />
      {data?.label && (
        <EdgeLabelRenderer>
          <div
            data-testid="graph-edge-label"
            className="nodrag nopan pointer-events-none absolute rounded bg-background/90 px-1 text-[11px] whitespace-nowrap text-muted-foreground"
            style={{ transform: `translate(-50%, -50%) translate(${lx}px, ${ly}px)` }}
          >
            {data.label}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  );
}

const nodeTypes = { person: PersonNodeView };
const edgeTypes = { rel: RelEdgeView };

type GraphProps = {
  roomId: string;
  view: MemoryView;
  /** 패널에서 고치기 → 표와 같은 저장(잠김). 실패 문구를 돌려준다 */
  saveNode: (id: string, data: unknown) => Promise<string | null>;
  /** 자동 배치로 되돌린 뒤 데이터 다시 읽기 */
  refresh: () => Promise<void>;
};

export function MemoryGraph(props: GraphProps) {
  const { view } = props;
  const nodes = view.nodes.filter((n) => n.status === "active");
  const ids = new Set(nodes.map((n) => n.id));
  const edges = view.edges.filter((e) => e.status === "active" && ids.has(e.src) && ids.has(e.dst));
  // 데이터(노드·위치·관계)가 바뀌면 캔버스를 새로 만든다 — 끌어 옮기는 동안의 위치는 캔버스가 들고 있다
  const signature = JSON.stringify([
    nodes.map((n) => [n.id, n.name, n.kind, n.locked, n.layout ?? null]),
    edges.map((e) => [e.id, e.src, e.dst, e.relation, e.affinity]),
  ]);
  if (nodes.length === 0) {
    return <p className="text-sm text-muted-foreground">아직 그릴 인물이 없어요.</p>;
  }
  return <GraphCanvas key={signature} {...props} nodes={nodes} edges={edges} />;
}

function GraphCanvas({
  roomId,
  view,
  saveNode,
  refresh,
  nodes: viewNodes,
  edges: viewEdges,
}: GraphProps & { nodes: MemoryViewNode[]; edges: MemoryView["edges"] }) {
  const initialNodes = useMemo<PersonNode[]>(() => {
    const pos = layoutGraph(
      viewNodes.map((n) => ({ id: n.id, kind: n.kind, layout: n.layout ?? null })),
      viewEdges,
    );
    return viewNodes.map((n) => ({
      id: n.id,
      type: "person",
      position: pos.get(n.id) ?? { x: 0, y: 0 },
      ariaLabel: `${NODE_KIND_LABEL[n.kind] ?? n.kind} ${n.name}`,
      data: { name: n.name, kind: n.kind, locked: n.locked },
    }));
  }, [viewNodes, viewEdges]);
  const edges = useMemo<RelEdge[]>(() => {
    const pairs = new Set(viewEdges.map((e) => `${e.src}>${e.dst}`));
    return viewEdges.map((e) => {
      const aff = formatAffinity(e.affinity);
      return {
        id: e.id,
        type: "rel",
        source: e.src,
        target: e.dst,
        markerEnd: { type: MarkerType.ArrowClosed, width: 16, height: 16 },
        data: {
          label: aff ? `${e.relation} ${aff}` : e.relation,
          // 반대 방향 관계가 있으면 둘을 양옆으로(방향마다 자기 오른쪽으로)
          offset: pairs.has(`${e.dst}>${e.src}`) ? 10 : 0,
        },
      };
    });
  }, [viewEdges]);

  const [nodes, , onNodesChange] = useNodesState(initialNodes);
  const [selected, setSelected] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saving, startSaving] = useTransition();
  const hasLayout = viewNodes.some((n) => n.layout);

  const persist = (moved: PersonNode[]) => {
    const layout = Object.fromEntries(moved.map((n) => [n.id, n.position]));
    startSaving(async () => {
      const r = await saveNodeLayout(roomId, layout);
      setSaveError(r.ok ? null : r.error);
    });
  };
  const resetLayout = () => {
    startSaving(async () => {
      const r = await saveNodeLayout(
        roomId,
        Object.fromEntries(viewNodes.filter((n) => n.layout).map((n) => [n.id, null])),
      );
      setSaveError(r.ok ? null : r.error);
      if (r.ok) await refresh();
    });
  };

  const node = selected ? viewNodes.find((n) => n.id === selected) : undefined;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <Legend kinds={[...new Set(viewNodes.map((n) => n.kind))]} />
        <span className="ml-auto" aria-live="polite">
          {saving ? "저장하는 중…" : "점을 끌어 옮기면 그 자리가 저장돼요"}
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={!hasLayout || saving}
          onClick={resetLayout}
        >
          자동 배치로 되돌리기
        </Button>
      </div>
      {saveError && (
        <p role="alert" className="text-sm text-destructive">
          {saveError}
        </p>
      )}
      <div className="flex flex-col gap-3 md:flex-row">
        <div
          className="h-[60vh] min-h-96 flex-1 overflow-hidden rounded-md border"
          data-testid="memory-graph"
        >
          <ReactFlow<PersonNode, RelEdge>
            nodes={nodes}
            edges={edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            onNodesChange={onNodesChange}
            onNodeClick={(_, n) => setSelected(n.id)}
            onPaneClick={() => setSelected(null)}
            onNodeDragStop={(_, _n, moved) => persist(moved)}
            nodesConnectable={false}
            edgesFocusable={false}
            deleteKeyCode={null}
            fitView
            fitViewOptions={{ padding: "48px", maxZoom: 1.2 }}
            minZoom={0.1}
            proOptions={{ hideAttribution: true }}
          >
            <Background gap={24} size={1} />
            <Controls showInteractive={false} />
          </ReactFlow>
        </div>
        {/* 패널 자리는 늘 둔다 — 열고 닫을 때 그래프 크기가 바뀌어 화면 밖으로 밀리지 않게 */}
        {node ? (
          <NodePanel
            key={node.id}
            node={node}
            view={view}
            onClose={() => setSelected(null)}
            saveNode={saveNode}
          />
        ) : (
          <p className="hidden w-80 shrink-0 rounded-md border border-dashed p-3 text-sm text-muted-foreground md:block">
            점을 누르면 그 인물·장소의 설명, 관계, 기억이 여기에 보여요.
          </p>
        )}
      </div>
    </div>
  );
}

function Legend({ kinds }: { kinds: string[] }) {
  const order = Object.keys(NODE_COLOR);
  return (
    <ul className="flex flex-wrap gap-x-3 gap-y-1" aria-label="점 색">
      {kinds
        .sort((a, b) => order.indexOf(a) - order.indexOf(b))
        .map((k) => (
          <li key={k} className="flex items-center gap-1">
            <span className={cn("size-2.5 rounded-full", NODE_COLOR[k] ?? "bg-slate-500")} />
            {NODE_KIND_LABEL[k] ?? k}
          </li>
        ))}
    </ul>
  );
}

function NodePanel({
  node,
  view,
  onClose,
  saveNode,
}: {
  node: MemoryViewNode;
  view: MemoryView;
  onClose: () => void;
  saveNode: GraphProps["saveNode"];
}) {
  const [editing, setEditing] = useState(false);
  const nameOf = (id: string) => view.nodes.find((n) => n.id === id)?.name ?? "?";
  const relations = view.edges.filter(
    (e) => e.status === "active" && (e.src === node.id || e.dst === node.id),
  );
  const memories = view.memories.filter(
    (m) => m.status === "active" && m.subjects.includes(node.id),
  );
  const attrs = Object.entries(node.attributes);
  const fixedKind = node.kind === "character" || node.kind === "user";
  const value: NodeFormValue = {
    name: node.name,
    kind: node.kind,
    aliases: node.aliases,
    summary: node.summary ?? "",
    attributes: node.attributes,
  };

  return (
    <aside
      aria-label={`${node.name} 자세히`}
      className="flex max-h-[60vh] w-full shrink-0 flex-col gap-3 overflow-y-auto rounded-md border p-3 text-sm md:w-80"
    >
      <div className="flex items-start gap-2">
        <span className={cn("mt-1 size-3 shrink-0 rounded-full", NODE_COLOR[node.kind])} />
        <div className="min-w-0 flex-1">
          <h3 className="font-semibold">
            {node.name}
            {node.locked && (
              <LockIcon className="ml-1 inline size-3.5 text-muted-foreground" aria-label="잠김" />
            )}
          </h3>
          <p className="text-xs text-muted-foreground">
            {NODE_KIND_LABEL[node.kind] ?? node.kind}
            {node.aliases.length > 0 && ` · ${node.aliases.join(", ")}`}
          </p>
        </div>
        {!editing && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7"
            onClick={() => setEditing(true)}
          >
            <PencilIcon />
            <span className="sr-only">고치기</span>
          </Button>
        )}
        <Button type="button" size="icon" variant="ghost" className="size-7" onClick={onClose}>
          <XIcon />
          <span className="sr-only">닫기</span>
        </Button>
      </div>

      {editing ? (
        <NodeForm
          initial={value}
          onCancel={() => setEditing(false)}
          onSave={async (v) => {
            const failed = await saveNode(node.id, fixedKind ? { ...v, kind: undefined } : v);
            if (!failed) setEditing(false);
            return failed;
          }}
        />
      ) : (
        (node.summary || attrs.length > 0) && (
          <div className="flex flex-col gap-1">
            {node.summary && <p>{node.summary}</p>}
            {attrs.length > 0 && (
              <p className="text-xs text-muted-foreground">
                {attrs.map(([k, v]) => `${k}: ${v}`).join(" · ")}
              </p>
            )}
          </div>
        )
      )}

      <section aria-label="관계" className="flex flex-col gap-1">
        <h4 className="text-xs font-medium text-muted-foreground">관계 {relations.length}</h4>
        {relations.length === 0 ? (
          <p className="text-xs text-muted-foreground">없음</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {relations.map((e) => {
              const aff = formatAffinity(e.affinity);
              return (
                <li key={e.id}>
                  {nameOf(e.src)} → {nameOf(e.dst)}: {e.relation}
                  {aff && <span className="text-muted-foreground"> ({aff})</span>}
                  {e.description && (
                    <span className="block text-xs text-muted-foreground">{e.description}</span>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section aria-label="기억" className="flex flex-col gap-1">
        <h4 className="text-xs font-medium text-muted-foreground">
          {node.name}에 대한 기억 {memories.length}
        </h4>
        {memories.length === 0 ? (
          <p className="text-xs text-muted-foreground">없음</p>
        ) : (
          <ul className="flex flex-col gap-1">
            {memories.map((m) => (
              <li key={m.id}>
                <span className="text-xs text-muted-foreground">
                  {MEMORY_KIND_LABEL[m.kind] ?? m.kind}·{m.importance}{" "}
                </span>
                {m.content}
              </li>
            ))}
          </ul>
        )}
      </section>
    </aside>
  );
}
