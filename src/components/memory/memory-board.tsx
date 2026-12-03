"use client";

import {
  LockIcon,
  LockOpenIcon,
  PencilIcon,
  PlusIcon,
  RefreshCwIcon,
  RotateCcwIcon,
  SparklesIcon,
  Trash2Icon,
  UnlinkIcon,
} from "lucide-react";
import { useMemo, useState, useTransition } from "react";

import { getRoomMemory } from "@/app/rooms/actions";
import {
  resolveMemoryProposal,
  saveMemoryItem,
  setMemoryItemState,
  type MemoryTable,
} from "@/app/rooms/memory-actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  describeProposal,
  formatAffinity,
  jobStatusText,
  MEMORY_KIND_LABEL,
  MEMORY_STATUS_LABEL,
  messagesUntilNextExtract,
  NODE_KIND_LABEL,
  ORIGIN_LABEL,
  type MemoryProposal,
  type MemoryView,
  type MemoryViewEdge,
  type MemoryViewMemory,
  type MemoryViewNode,
} from "@/lib/memory/view";
import { cn } from "@/lib/utils";

import { DataTable, type Columns } from "./data-table";
import {
  EdgeForm,
  MemoryForm,
  NodeForm,
  SELECT_CLASS,
  type EdgeFormValue,
  type MemoryFormValue,
  type NodeFormValue,
  type NodeOption,
} from "./memory-forms";
import { SummaryPanel } from "./summary-panel";

/**
 * 기억 표(M2-6·M2-7, 묶음 C1): 채팅방의 기억·인물·관계·줄거리를 표로 보고 고친다.
 * - 고치거나 추가하면 그 항목은 잠긴다(🔒) — 이후 자동 추출은 그 항목을 바꾸지 못하고 "AI 제안"만 남긴다.
 * - AI 제안은 해당 행의 배지와 "AI 제안" 탭에서 수락(적용)·거절.
 * - 지우기는 무효로 바꾸는 것(휴지통) — 상태 필터 "지운·대체된 것"에서 되살린다.
 * - 새 기억 알림(M2-10)을 눌러 오면 since 뒤에 자동 추출이 만든·바꾼 항목을 강조한다.
 */
type Tab = "memories" | "nodes" | "edges" | "summary" | "proposals";
type StatusFilter = "active" | "removed" | "all";
type Expanded = { id: string; mode: "edit" | "proposals" } | null;

export function MemoryBoard({ roomId, initialView }: { roomId: string; initialView: MemoryView }) {
  const [view, setView] = useState(initialView);
  const [tab, setTab] = useState<Tab>("memories");
  const [loadError, setLoadError] = useState<string | null>(null);
  const [refreshing, startRefresh] = useTransition();
  const highlight = useMemo(() => new Set(initialView.highlightIds), [initialView.highlightIds]);

  const refresh = () =>
    new Promise<void>((resolve) => {
      startRefresh(async () => {
        const r = await getRoomMemory(roomId);
        if (r.ok) {
          setView(r.view);
          setLoadError(null);
        } else setLoadError(r.error);
        resolve();
      });
    });

  // 저장·상태 바꾸기 뒤 표를 다시 읽는다. 실패 문구는 부른 곳(폼·행)에 보여 준다
  const save = async (table: MemoryTable, id: string | null, data: unknown) => {
    const r = await saveMemoryItem(roomId, table, id, data);
    if (!r.ok) return r.error;
    await refresh();
    return null;
  };
  const setState = async (
    table: MemoryTable,
    id: string,
    action: "delete" | "restore" | "lock" | "unlock",
  ) => {
    const r = await setMemoryItemState(roomId, table, id, action);
    if (!r.ok) return r.error;
    await refresh();
    return null;
  };
  const resolve = async (opId: number, accept: boolean) => {
    const r = await resolveMemoryProposal(roomId, opId, accept);
    if (!r.ok) return r.error;
    await refresh();
    return null;
  };

  const proposalsOf = (id: string) => view.proposals.filter((p) => p.targetId === id);
  const activeNodes = view.nodes.filter((n) => n.status === "active");
  const nodeOptions: NodeOption[] = activeNodes.map((n) => ({
    id: n.id,
    name: n.name,
    kind: n.kind,
  }));
  const nameOf = (id: string) => view.nodes.find((n) => n.id === id)?.name ?? "(지운 인물)";
  const ctx: TabContext = {
    view,
    save,
    setState,
    resolve,
    proposalsOf,
    nodeOptions,
    nameOf,
    highlight,
  };

  const tabs: [Tab, string][] = [
    ["memories", `기억 ${view.memories.filter((m) => m.status === "active").length}`],
    ["nodes", `인물·장소 ${activeNodes.length}`],
    ["edges", `관계 ${view.edges.filter((e) => e.status === "active").length}`],
    ["summary", "줄거리"],
  ];
  if (view.proposals.length) tabs.push(["proposals", `AI 제안 ${view.proposals.length}`]);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-muted-foreground" data-testid="memory-status">
        {statusLine(view)}
      </p>
      <div className="flex flex-wrap items-center gap-1" role="tablist" aria-label="기억 종류">
        {tabs.map(([key, label]) => (
          <Button
            key={key}
            type="button"
            role="tab"
            aria-selected={tab === key}
            size="sm"
            variant={tab === key ? "secondary" : "ghost"}
            className={cn(key === "proposals" && "text-amber-700 dark:text-amber-400")}
            onClick={() => setTab(key)}
          >
            {key === "proposals" && <SparklesIcon />}
            {label}
          </Button>
        ))}
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto text-muted-foreground"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          <RefreshCwIcon className={cn(refreshing && "animate-spin")} />
          새로 고침
        </Button>
      </div>
      {loadError && (
        <p role="alert" className="text-sm text-destructive">
          {loadError}
        </p>
      )}
      <div role="tabpanel">
        {tab === "memories" && <MemoriesTab ctx={ctx} />}
        {tab === "nodes" && <NodesTab ctx={ctx} />}
        {tab === "edges" && <EdgesTab ctx={ctx} />}
        {tab === "summary" && (
          <SummaryPanel roomId={roomId} view={view} onChanged={() => void refresh()} />
        )}
        {tab === "proposals" && (
          <ProposalList proposals={view.proposals} view={view} onResolve={resolve} />
        )}
      </div>
    </div>
  );
}

type TabContext = {
  view: MemoryView;
  save: (table: MemoryTable, id: string | null, data: unknown) => Promise<string | null>;
  setState: (
    table: MemoryTable,
    id: string,
    action: "delete" | "restore" | "lock" | "unlock",
  ) => Promise<string | null>;
  resolve: (opId: number, accept: boolean) => Promise<string | null>;
  proposalsOf: (id: string) => MemoryProposal[];
  nodeOptions: NodeOption[];
  nameOf: (id: string) => string;
  highlight: Set<string>;
};

function statusLine(view: MemoryView): string {
  const job = jobStatusText(view.lastJob);
  const left = messagesUntilNextExtract(view);
  const next =
    view.lastJob?.status === "running" || view.lastJob?.status === "queued"
      ? null
      : left > 0
        ? `메시지 ${left}개 더 쌓이면 다음 정리`
        : "다음 답 뒤에 정리";
  return [job ?? "아직 정리한 대화가 없어요", next].filter(Boolean).join(" · ");
}

function statusMatches(status: string, filter: StatusFilter): boolean {
  if (filter === "all") return true;
  return filter === "active" ? status === "active" : status !== "active";
}

// ───────────── 작은 표시 ─────────────
function Badge({
  children,
  className,
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title?: string;
}) {
  return (
    <span
      title={title}
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-sm border px-1 text-[11px] leading-4 whitespace-nowrap text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** 출처·잠금·근거 사라짐·새 항목 배지 */
function ItemBadges({
  item,
  isNew,
}: {
  item: { origin: string; locked: boolean; status: string; sourceGone: boolean };
  isNew: boolean;
}) {
  return (
    <span className="flex flex-wrap items-center gap-1">
      {isNew && <Badge className="border-sky-300 text-sky-700 dark:text-sky-400">새로</Badge>}
      <Badge>{ORIGIN_LABEL[item.origin] ?? item.origin}</Badge>
      {item.locked && (
        <Badge>
          <LockIcon className="size-3" aria-hidden />
          잠김
        </Badge>
      )}
      {item.status !== "active" && <Badge>{MEMORY_STATUS_LABEL[item.status] ?? item.status}</Badge>}
      {item.sourceGone && (
        <Badge
          className="border-amber-300 text-amber-700 dark:text-amber-400"
          title="이 항목의 근거 메시지가 되감기·삭제로 사라졌어요. 맞는지 확인해 보세요"
        >
          <UnlinkIcon className="size-3" aria-hidden />
          근거 사라짐
        </Badge>
      )}
    </span>
  );
}

/** 행 끝의 도구: AI 제안 배지·고치기·잠금·지우기/되살리기 */
function RowActions({
  table,
  item,
  label,
  proposals,
  expanded,
  onExpand,
  setState,
  canDelete = true,
}: {
  table: MemoryTable;
  item: { id: string; status: string; locked: boolean };
  label: string;
  proposals: number;
  expanded: Expanded;
  onExpand: (e: Expanded) => void;
  setState: TabContext["setState"];
  canDelete?: boolean;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const run = (action: "delete" | "restore" | "lock" | "unlock") => {
    if (
      action === "delete" &&
      !window.confirm(`"${label}"을(를) 지울까요? 지운 항목은 되살릴 수 있어요.`)
    )
      return;
    setError(null);
    startTransition(async () => {
      const failed = await setState(table, item.id, action);
      if (failed) setError(failed);
    });
  };
  const toggle = (mode: "edit" | "proposals") =>
    onExpand(expanded?.id === item.id && expanded.mode === mode ? null : { id: item.id, mode });
  const active = item.status === "active";
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex items-center gap-0.5">
        {proposals > 0 && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            className="h-7 border-amber-300 px-2 text-xs text-amber-700 dark:text-amber-400"
            aria-expanded={expanded?.id === item.id && expanded.mode === "proposals"}
            onClick={() => toggle("proposals")}
          >
            <SparklesIcon />
            AI 제안{proposals > 1 ? ` ${proposals}` : ""}
          </Button>
        )}
        {active && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={`${label} 고치기`}
            title="고치기(고치면 잠겨요)"
            onClick={() => toggle("edit")}
          >
            <PencilIcon />
          </Button>
        )}
        {active && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={item.locked ? `${label} 잠금 풀기` : `${label} 잠그기`}
            title={
              item.locked ? "잠금 풀기 — AI가 다시 고칠 수 있어요" : "잠그기 — AI는 제안만 해요"
            }
            disabled={pending}
            onClick={() => run(item.locked ? "unlock" : "lock")}
          >
            {item.locked ? <LockIcon /> : <LockOpenIcon className="opacity-50" />}
          </Button>
        )}
        {active && canDelete && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={`${label} 지우기`}
            title="지우기"
            disabled={pending}
            onClick={() => run("delete")}
          >
            <Trash2Icon />
          </Button>
        )}
        {item.status === "invalidated" && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="h-7 px-2 text-xs"
            aria-label={`${label} 되살리기`}
            disabled={pending}
            onClick={() => run("restore")}
          >
            <RotateCcwIcon />
            되살리기
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="max-w-48 text-right text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function ProposalList({
  proposals,
  view,
  onResolve,
}: {
  proposals: MemoryProposal[];
  view: MemoryView;
  onResolve: TabContext["resolve"];
}) {
  if (!proposals.length) return <p className="text-sm text-muted-foreground">AI 제안이 없어요.</p>;
  return (
    <ul className="flex flex-col gap-2" aria-label="AI 제안">
      {proposals.map((p) => (
        <ProposalItem key={p.id} proposal={p} view={view} onResolve={onResolve} />
      ))}
    </ul>
  );
}

function ProposalItem({
  proposal,
  view,
  onResolve,
}: {
  proposal: MemoryProposal;
  view: MemoryView;
  onResolve: TabContext["resolve"];
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const text = describeProposal(proposal, view) ?? "(대상을 찾을 수 없는 제안)";
  const run = (accept: boolean) => {
    setError(null);
    startTransition(async () => {
      const failed = await onResolve(proposal.id, accept);
      if (failed) setError(failed);
    });
  };
  return (
    <li className="flex flex-col gap-1 rounded-md border border-dashed border-amber-300 p-2">
      <p className="text-sm">{text}</p>
      <div className="flex items-center gap-2">
        <span className="text-xs text-muted-foreground">
          잠긴 항목이라 AI가 바꾸지 않고 제안만 남겼어요
        </span>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="ml-auto h-7"
          disabled={pending}
          onClick={() => run(false)}
        >
          거절
        </Button>
        <Button
          type="button"
          size="sm"
          className="h-7"
          disabled={pending}
          onClick={() => run(true)}
        >
          수락
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </li>
  );
}

function FilterBar({ children }: { children: React.ReactNode }) {
  return <div className="flex flex-wrap items-center gap-2 text-sm">{children}</div>;
}

function StatusSelect({
  value,
  onChange,
}: {
  value: StatusFilter;
  onChange: (v: StatusFilter) => void;
}) {
  return (
    <select
      aria-label="상태"
      className={SELECT_CLASS}
      value={value}
      onChange={(e) => onChange(e.target.value as StatusFilter)}
    >
      <option value="active">유효한 것</option>
      <option value="removed">지운·대체된 것</option>
      <option value="all">전부</option>
    </select>
  );
}

function rowTone(highlight: Set<string>, item: { id: string; status: string }) {
  return cn(
    highlight.has(item.id) && "bg-sky-50 dark:bg-sky-950/40",
    item.status !== "active" && "text-muted-foreground",
  );
}

// ───────────── 기억 탭 ─────────────
function MemoriesTab({ ctx }: { ctx: TabContext }) {
  const { view, nameOf, nodeOptions, highlight } = ctx;
  const [status, setStatus] = useState<StatusFilter>("active");
  const [kind, setKind] = useState("");
  const [minImportance, setMinImportance] = useState(1);
  const [knower, setKnower] = useState("");
  const [text, setText] = useState("");
  const [expanded, setExpanded] = useState<Expanded>(null);
  const [adding, setAdding] = useState(false);

  const columns: Columns<MemoryViewMemory> = [
    {
      id: "content",
      accessorKey: "content",
      header: "기억",
      sortFn: "alphanumeric",
      filterFn: (row, _id, q: string) => row.original.content.includes(q),
      cell: ({ row }) => {
        const m = row.original;
        return (
          <div className="flex min-w-56 flex-col gap-1">
            <span className={cn(m.status !== "active" && "line-through")}>{m.content}</span>
            <span className="flex flex-wrap items-center gap-1">
              {m.pinned && <Badge>고정</Badge>}
              {m.storyTime && <Badge>{m.storyTime}</Badge>}
              <ItemBadges item={m} isNew={highlight.has(m.id)} />
            </span>
          </div>
        );
      },
    },
    {
      id: "kind",
      accessorKey: "kind",
      header: "종류",
      sortFn: "alphanumeric",
      filterFn: (row, _id, v: string) => row.original.kind === v,
      cell: ({ row }) => MEMORY_KIND_LABEL[row.original.kind] ?? row.original.kind,
    },
    {
      id: "importance",
      accessorKey: "importance",
      header: "중요도",
      sortFn: "basic",
      sortDescFirst: true,
      filterFn: (row, _id, min: number) => row.original.importance >= min,
    },
    {
      id: "subjects",
      accessorFn: (m) => m.subjects.map(nameOf).join(", "),
      header: "누구·무엇",
      sortFn: "alphanumeric",
    },
    {
      id: "knowers",
      accessorFn: (m) => (m.knowledge === "everyone" ? "모두" : m.knowers.map(nameOf).join(", ")),
      header: "아는 사람",
      sortFn: "alphanumeric",
      filterFn: (row, _id, nodeId: string) =>
        row.original.knowledge === "everyone" || row.original.knowers.includes(nodeId),
    },
    {
      id: "seq",
      accessorFn: (m) => (m.sourceSeqs.length ? Math.max(...m.sourceSeqs) : 0),
      header: "근거",
      sortFn: "basic",
      sortDescFirst: true,
      cell: ({ row }) =>
        row.original.sourceSeqs.length ? (
          <span className="text-xs whitespace-nowrap text-muted-foreground">
            #{row.original.sourceSeqs.join(", #")}
          </span>
        ) : null,
    },
    {
      id: "status",
      accessorKey: "status",
      header: "",
      enableSorting: false,
      filterFn: (row, _id, f: StatusFilter) => statusMatches(row.original.status, f),
      cell: ({ row }) => (
        <RowActions
          table="memories"
          item={row.original}
          label={row.original.content.slice(0, 20)}
          proposals={ctx.proposalsOf(row.original.id).length}
          expanded={expanded}
          onExpand={setExpanded}
          setState={ctx.setState}
        />
      ),
    },
  ];

  const filters = [
    { id: "status", value: status },
    ...(kind ? [{ id: "kind", value: kind }] : []),
    ...(minImportance > 1 ? [{ id: "importance", value: minImportance }] : []),
    ...(knower ? [{ id: "knowers", value: knower }] : []),
    ...(text.trim() ? [{ id: "content", value: text.trim() }] : []),
  ];

  const toValue = (m?: MemoryViewMemory): MemoryFormValue => ({
    content: m?.content ?? "",
    kind: m?.kind ?? "fact",
    importance: m?.importance ?? 3,
    knowledge: m?.knowledge ?? "everyone",
    subjects: m?.subjects ?? [],
    knowers: m?.knowers ?? [],
    pinned: m?.pinned ?? false,
    storyTime: m?.storyTime ?? null,
  });
  const toData = (v: MemoryFormValue) => ({
    ...v,
    storyTime: v.storyTime?.trim() ? v.storyTime.trim() : null,
    knowers: v.knowledge === "scoped" ? v.knowers : [],
  });

  return (
    <div className="flex flex-col gap-3">
      <FilterBar>
        <StatusSelect value={status} onChange={setStatus} />
        <select
          aria-label="종류"
          className={SELECT_CLASS}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">모든 종류</option>
          {Object.entries(MEMORY_KIND_LABEL).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <select
          aria-label="중요도"
          className={SELECT_CLASS}
          value={minImportance}
          onChange={(e) => setMinImportance(Number(e.target.value))}
        >
          <option value={1}>모든 중요도</option>
          {[5, 4, 3, 2].map((n) => (
            <option key={n} value={n}>
              {n} 이상
            </option>
          ))}
        </select>
        <select
          aria-label="아는 사람"
          className={SELECT_CLASS}
          value={knower}
          onChange={(e) => setKnower(e.target.value)}
        >
          <option value="">아는 사람 전체</option>
          {nodeOptions
            .filter((n) => ["character", "user", "npc"].includes(n.kind))
            .map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}이(가) 아는 것
              </option>
            ))}
        </select>
        <Input
          aria-label="기억 찾기"
          className="h-9 w-40"
          placeholder="글자로 찾기"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
        <Button type="button" size="sm" className="ml-auto" onClick={() => setAdding((v) => !v)}>
          <PlusIcon />
          기억 추가
        </Button>
      </FilterBar>
      {adding && (
        <div className="rounded-md border p-3">
          <MemoryForm
            initial={toValue()}
            nodes={nodeOptions}
            onCancel={() => setAdding(false)}
            onSave={async (v) => {
              const failed = await ctx.save("memories", null, toData(v));
              if (!failed) setAdding(false);
              return failed;
            }}
          />
        </div>
      )}
      <DataTable
        label="기억"
        testId="memory-table"
        data={view.memories}
        columns={columns}
        filters={filters}
        expandedId={expanded?.id}
        rowClassName={(m) => rowTone(highlight, m)}
        empty={
          view.memories.length
            ? "조건에 맞는 기억이 없어요."
            : "아직 뽑힌 기억이 없어요. 대화가 6메시지 쌓일 때마다 정리해요."
        }
        renderExpanded={(m) =>
          expanded?.mode === "edit" ? (
            <MemoryForm
              initial={toValue(m)}
              nodes={nodeOptions}
              onCancel={() => setExpanded(null)}
              onSave={async (v) => {
                const failed = await ctx.save("memories", m.id, toData(v));
                if (!failed) setExpanded(null);
                return failed;
              }}
            />
          ) : (
            <ProposalList proposals={ctx.proposalsOf(m.id)} view={view} onResolve={ctx.resolve} />
          )
        }
      />
    </div>
  );
}

// ───────────── 인물·장소 탭 ─────────────
function NodesTab({ ctx }: { ctx: TabContext }) {
  const { view, highlight } = ctx;
  const [status, setStatus] = useState<StatusFilter>("active");
  const [kind, setKind] = useState("");
  const [expanded, setExpanded] = useState<Expanded>(null);
  const [adding, setAdding] = useState(false);

  const columns: Columns<MemoryViewNode> = [
    {
      id: "name",
      accessorKey: "name",
      header: "이름",
      sortFn: "alphanumeric",
      cell: ({ row }) => {
        const n = row.original;
        return (
          <div className="flex min-w-32 flex-col gap-1">
            <span className={cn("font-medium", n.status !== "active" && "line-through")}>
              {n.name}
            </span>
            {n.aliases.length > 0 && (
              <span className="text-xs text-muted-foreground">별칭: {n.aliases.join(", ")}</span>
            )}
            <ItemBadges item={n} isNew={highlight.has(n.id)} />
          </div>
        );
      },
    },
    {
      id: "kind",
      accessorKey: "kind",
      header: "종류",
      sortFn: "alphanumeric",
      filterFn: (row, _id, v: string) => row.original.kind === v,
      cell: ({ row }) => NODE_KIND_LABEL[row.original.kind] ?? row.original.kind,
    },
    {
      id: "summary",
      accessorFn: (n) => n.summary ?? "",
      header: "설명·속성",
      enableSorting: false,
      cell: ({ row }) => {
        const n = row.original;
        const attrs = Object.entries(n.attributes);
        return (
          <div className="flex min-w-48 flex-col gap-0.5">
            {n.summary && <span>{n.summary}</span>}
            {attrs.length > 0 && (
              <span className="text-xs text-muted-foreground">
                {attrs.map(([k, v]) => `${k}: ${v}`).join(" · ")}
              </span>
            )}
          </div>
        );
      },
    },
    {
      id: "status",
      accessorKey: "status",
      header: "",
      enableSorting: false,
      filterFn: (row, _id, f: StatusFilter) => statusMatches(row.original.status, f),
      cell: ({ row }) => (
        <RowActions
          table="mem_nodes"
          item={row.original}
          label={row.original.name}
          proposals={ctx.proposalsOf(row.original.id).length}
          expanded={expanded}
          onExpand={setExpanded}
          setState={ctx.setState}
          canDelete={!["character", "user"].includes(row.original.kind)}
        />
      ),
    },
  ];
  const filters = [{ id: "status", value: status }, ...(kind ? [{ id: "kind", value: kind }] : [])];
  const toValue = (n?: MemoryViewNode): NodeFormValue => ({
    name: n?.name ?? "",
    kind: n?.kind ?? "npc",
    aliases: n?.aliases ?? [],
    summary: n?.summary ?? "",
    attributes: n?.attributes ?? {},
  });
  const toData = (v: NodeFormValue, n?: MemoryViewNode) =>
    n && ["character", "user"].includes(n.kind) ? { ...v, kind: undefined } : v;

  return (
    <div className="flex flex-col gap-3">
      <FilterBar>
        <StatusSelect value={status} onChange={setStatus} />
        <select
          aria-label="종류"
          className={SELECT_CLASS}
          value={kind}
          onChange={(e) => setKind(e.target.value)}
        >
          <option value="">모든 종류</option>
          {Object.entries(NODE_KIND_LABEL).map(([k, label]) => (
            <option key={k} value={k}>
              {label}
            </option>
          ))}
        </select>
        <Button type="button" size="sm" className="ml-auto" onClick={() => setAdding((v) => !v)}>
          <PlusIcon />
          인물·장소 추가
        </Button>
      </FilterBar>
      {adding && (
        <div className="rounded-md border p-3">
          <NodeForm
            initial={toValue()}
            onCancel={() => setAdding(false)}
            onSave={async (v) => {
              const failed = await ctx.save("mem_nodes", null, toData(v));
              if (!failed) setAdding(false);
              return failed;
            }}
          />
        </div>
      )}
      <DataTable
        label="인물·장소"
        testId="memory-nodes"
        data={view.nodes}
        columns={columns}
        filters={filters}
        expandedId={expanded?.id}
        rowClassName={(n) => rowTone(highlight, n)}
        empty="조건에 맞는 인물·장소가 없어요."
        renderExpanded={(n) =>
          expanded?.mode === "edit" ? (
            <NodeForm
              initial={toValue(n)}
              onCancel={() => setExpanded(null)}
              onSave={async (v) => {
                const failed = await ctx.save("mem_nodes", n.id, toData(v, n));
                if (!failed) setExpanded(null);
                return failed;
              }}
            />
          ) : (
            <ProposalList proposals={ctx.proposalsOf(n.id)} view={view} onResolve={ctx.resolve} />
          )
        }
      />
    </div>
  );
}

// ───────────── 관계 탭 ─────────────
function EdgesTab({ ctx }: { ctx: TabContext }) {
  const { view, highlight, nodeOptions } = ctx;
  const [status, setStatus] = useState<StatusFilter>("active");
  const [node, setNode] = useState("");
  const [expanded, setExpanded] = useState<Expanded>(null);
  const [adding, setAdding] = useState(false);

  const columns: Columns<MemoryViewEdge> = [
    {
      id: "pair",
      accessorFn: (e) => `${e.srcName} → ${e.dstName}`,
      header: "누가 → 누구",
      sortFn: "alphanumeric",
      filterFn: (row, _id, nodeId: string) =>
        row.original.src === nodeId || row.original.dst === nodeId,
      cell: ({ row }) => (
        <span className="whitespace-nowrap">
          {row.original.srcName} → {row.original.dstName}
        </span>
      ),
    },
    {
      id: "relation",
      accessorKey: "relation",
      header: "관계",
      sortFn: "alphanumeric",
      cell: ({ row }) => {
        const e = row.original;
        return (
          <div className="flex min-w-40 flex-col gap-1">
            <span className={cn("font-medium", e.status !== "active" && "line-through")}>
              {e.relation}
            </span>
            {e.description && (
              <span className="text-xs text-muted-foreground">{e.description}</span>
            )}
            <ItemBadges item={e} isNew={highlight.has(e.id)} />
          </div>
        );
      },
    },
    {
      id: "affinity",
      accessorFn: (e) => e.affinity ?? -1000,
      header: "호감도",
      sortFn: "basic",
      sortDescFirst: true,
      cell: ({ row }) => {
        const a = row.original.affinity;
        const text = formatAffinity(a);
        return text ? (
          <span
            className={cn(
              "tabular-nums",
              a! > 0 && "text-emerald-700 dark:text-emerald-400",
              a! < 0 && "text-rose-700 dark:text-rose-400",
            )}
          >
            {text}
          </span>
        ) : (
          <span className="text-muted-foreground">—</span>
        );
      },
    },
    {
      id: "status",
      accessorKey: "status",
      header: "",
      enableSorting: false,
      filterFn: (row, _id, f: StatusFilter) => statusMatches(row.original.status, f),
      cell: ({ row }) => (
        <RowActions
          table="mem_edges"
          item={row.original}
          label={`${row.original.srcName} → ${row.original.dstName}`}
          proposals={ctx.proposalsOf(row.original.id).length}
          expanded={expanded}
          onExpand={setExpanded}
          setState={ctx.setState}
        />
      ),
    },
  ];
  const filters = [{ id: "status", value: status }, ...(node ? [{ id: "pair", value: node }] : [])];
  const toValue = (e?: MemoryViewEdge): EdgeFormValue => ({
    src: e?.src ?? "",
    dst: e?.dst ?? "",
    relation: e?.relation ?? "",
    description: e?.description ?? "",
    affinity: e?.affinity ?? null,
  });

  return (
    <div className="flex flex-col gap-3">
      <FilterBar>
        <StatusSelect value={status} onChange={setStatus} />
        <select
          aria-label="인물"
          className={SELECT_CLASS}
          value={node}
          onChange={(e) => setNode(e.target.value)}
        >
          <option value="">모든 인물</option>
          {nodeOptions.map((n) => (
            <option key={n.id} value={n.id}>
              {n.name}
            </option>
          ))}
        </select>
        <Button type="button" size="sm" className="ml-auto" onClick={() => setAdding((v) => !v)}>
          <PlusIcon />
          관계 추가
        </Button>
      </FilterBar>
      {adding && (
        <div className="rounded-md border p-3">
          <EdgeForm
            initial={toValue()}
            nodes={nodeOptions}
            isNew
            onCancel={() => setAdding(false)}
            onSave={async (v) => {
              const failed = await ctx.save("mem_edges", null, v);
              if (!failed) setAdding(false);
              return failed;
            }}
          />
        </div>
      )}
      <DataTable
        label="관계"
        testId="memory-edges"
        data={view.edges}
        columns={columns}
        filters={filters}
        expandedId={expanded?.id}
        rowClassName={(e) => rowTone(highlight, e)}
        empty={view.edges.length ? "조건에 맞는 관계가 없어요." : "아직 정리된 관계가 없어요."}
        renderExpanded={(e) =>
          expanded?.mode === "edit" ? (
            <EdgeForm
              initial={toValue(e)}
              nodes={nodeOptions}
              isNew={false}
              onCancel={() => setExpanded(null)}
              onSave={async (v) => {
                const failed = await ctx.save("mem_edges", e.id, {
                  relation: v.relation,
                  description: v.description,
                  affinity: v.affinity,
                });
                if (!failed) setExpanded(null);
                return failed;
              }}
            />
          ) : (
            <ProposalList proposals={ctx.proposalsOf(e.id)} view={view} onResolve={ctx.resolve} />
          )
        }
      />
    </div>
  );
}
