"use client";

import { PencilIcon, PlusIcon, Trash2Icon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { deleteCanonItem, saveCanonItem } from "@/app/stories/canon-actions";
import { Button } from "@/components/ui/button";
import { formatAffinity, MEMORY_KIND_LABEL, NODE_KIND_LABEL } from "@/lib/memory/view";
import type { Canon, CanonEdge, CanonMemory, CanonNode } from "@/lib/stories/canon";

import { DataTable, type Columns } from "./data-table";
import { EdgeForm, MemoryForm, NodeForm, type NodeOption } from "./memory-forms";

type Table = "canon_nodes" | "canon_edges" | "canon_memories";

/**
 * 원작 기억 입력(M2-14): 작품에 인물·관계(호감도)·기억을 넣어 두면 새 채팅방을 만들 때 복사된다.
 * 채팅방 기억 표(M2-6)와 같은 표(DataTable)·폼(memory-forms)을 쓴다. 원작에는 잠금·상태·근거가 없다.
 * 저장하면 서버 컴포넌트를 다시 그린다(router.refresh).
 */
export function CanonEditor({ storyId, canon }: { storyId: string; canon: Canon }) {
  const router = useRouter();
  const [, startRefresh] = useTransition();
  const nodes: NodeOption[] = canon.nodes.map((n) => ({ id: n.id, name: n.name, kind: n.kind }));
  const nameOf = (id: string) => canon.nodes.find((n) => n.id === id)?.name ?? "?";

  const save = async (table: Table, id: string | null, data: unknown) => {
    const r = await saveCanonItem(storyId, table, id, data);
    if (!r.ok) return r.error;
    startRefresh(() => router.refresh());
    return null;
  };
  const remove = async (table: Table, id: string, label: string) => {
    if (!window.confirm(`"${label}"을(를) 지울까요?`)) return null;
    const r = await deleteCanonItem(storyId, table, id);
    if (!r.ok) return r.error;
    startRefresh(() => router.refresh());
    return null;
  };

  return (
    <div className="flex flex-col gap-8">
      <NodesSection canon={canon} save={save} remove={remove} />
      <EdgesSection canon={canon} nodes={nodes} nameOf={nameOf} save={save} remove={remove} />
      <MemoriesSection canon={canon} nodes={nodes} nameOf={nameOf} save={save} remove={remove} />
    </div>
  );
}

type SaveFn = (table: Table, id: string | null, data: unknown) => Promise<string | null>;
type RemoveFn = (table: Table, id: string, label: string) => Promise<string | null>;

function Section({
  title,
  description,
  addLabel,
  form,
  adding,
  onAdd,
  children,
}: {
  title: string;
  description: string;
  addLabel: string;
  form: React.ReactNode;
  adding: boolean;
  onAdd: () => void;
  children: React.ReactNode;
}) {
  return (
    <section className="flex flex-col gap-3" aria-label={title}>
      <div className="flex items-end justify-between gap-2">
        <div>
          <h2 className="font-semibold">{title}</h2>
          <p className="text-sm text-muted-foreground">{description}</p>
        </div>
        <Button type="button" size="sm" onClick={onAdd}>
          <PlusIcon />
          {addLabel}
        </Button>
      </div>
      {adding && <div className="rounded-md border p-3">{form}</div>}
      {children}
    </section>
  );
}

function Actions({
  label,
  onEdit,
  onDelete,
}: {
  label: string;
  onEdit: () => void;
  onDelete?: () => Promise<string | null>;
}) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  return (
    <div className="flex flex-col items-end gap-1">
      <div className="flex gap-0.5">
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="size-7"
          aria-label={`${label} 고치기`}
          onClick={onEdit}
        >
          <PencilIcon />
        </Button>
        {onDelete && (
          <Button
            type="button"
            size="icon"
            variant="ghost"
            className="size-7"
            aria-label={`${label} 지우기`}
            disabled={pending}
            onClick={() =>
              startTransition(async () => {
                setError(await onDelete());
              })
            }
          >
            <Trash2Icon />
          </Button>
        )}
      </div>
      {error && (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function NodesSection({ canon, save, remove }: { canon: Canon; save: SaveFn; remove: RemoveFn }) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const toggle = (id: string) => setEditing((cur) => (cur === id ? null : id));
  const columns: Columns<CanonNode> = [
    {
      id: "name",
      accessorKey: "name",
      header: "이름",
      sortFn: "alphanumeric",
      cell: ({ row }) => (
        <div className="flex min-w-28 flex-col">
          <span className="font-medium">{row.original.name}</span>
          {row.original.isUser && (
            <span className="text-xs text-muted-foreground">대화를 시작할 때 고른 페르소나</span>
          )}
          {row.original.aliases.length > 0 && (
            <span className="text-xs text-muted-foreground">
              별칭: {row.original.aliases.join(", ")}
            </span>
          )}
        </div>
      ),
    },
    {
      id: "kind",
      accessorKey: "kind",
      header: "종류",
      sortFn: "alphanumeric",
      cell: ({ row }) =>
        row.original.isUser
          ? "페르소나"
          : (NODE_KIND_LABEL[row.original.kind] ?? row.original.kind),
    },
    {
      id: "summary",
      accessorKey: "summary",
      header: "설명",
      enableSorting: false,
      // 캐릭터·{{user}}의 설명은 캐릭터 설정·페르소나 설명이 맡는다(매 답 프롬프트에 들어감, C1 검수)
      cell: ({ row }) => {
        const n = row.original;
        if (n.summary || !(n.isUser || n.characterId)) return n.summary;
        return (
          <span className="text-xs text-muted-foreground">
            {n.isUser ? "페르소나 설명을 써요" : "캐릭터 설정을 써요"}
          </span>
        );
      },
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      cell: ({ row }) => {
        const n = row.original;
        const fixed = n.isUser || !!n.characterId;
        return (
          <Actions
            label={n.name}
            onEdit={() => toggle(n.id)}
            onDelete={fixed ? undefined : () => remove("canon_nodes", n.id, n.name)}
          />
        );
      },
    },
  ];
  return (
    <Section
      title="인물·장소"
      description="등장 캐릭터와 {{user}}(대화를 시작할 때 고르는 페르소나)는 자동으로 있어요. 둘의 설명은 캐릭터 설정·페르소나 설명이 맡으니, 여기에는 그 밖의 인물·장소·물건을 넣어요. 글에 {{user}}라고 쓰면 채팅방에서 페르소나 이름으로 바뀌어요."
      addLabel="인물·장소 추가"
      adding={adding}
      onAdd={() => setAdding((v) => !v)}
      form={
        <NodeForm
          withAttributes={false}
          initial={{ name: "", kind: "npc", aliases: [], summary: "" }}
          onCancel={() => setAdding(false)}
          onSave={async (v) => {
            const failed = await save("canon_nodes", null, v);
            if (!failed) setAdding(false);
            return failed;
          }}
        />
      }
    >
      <DataTable
        label="원작 인물·장소"
        testId="canon-nodes"
        data={canon.nodes}
        columns={columns}
        filters={[]}
        expandedId={editing}
        empty="아직 없어요."
        renderExpanded={(n) => (
          <NodeForm
            withAttributes={false}
            withSummary={!(n.isUser || n.characterId) || !!n.summary}
            fixedName={
              n.isUser
                ? "대화를 시작할 때 고른 페르소나 이름이 들어가요"
                : n.characterId
                  ? "캐릭터 이름을 따라가요"
                  : undefined
            }
            initial={{
              name: n.name,
              kind: n.kind,
              aliases: n.aliases,
              summary: n.summary,
            }}
            onCancel={() => setEditing(null)}
            onSave={async (v) => {
              const failed = await save("canon_nodes", n.id, {
                ...v,
                kind: n.isUser || n.characterId ? undefined : v.kind,
              });
              if (!failed) setEditing(null);
              return failed;
            }}
          />
        )}
      />
    </Section>
  );
}

function EdgesSection({
  canon,
  nodes,
  nameOf,
  save,
  remove,
}: {
  canon: Canon;
  nodes: NodeOption[];
  nameOf: (id: string) => string;
  save: SaveFn;
  remove: RemoveFn;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const columns: Columns<CanonEdge> = [
    {
      id: "pair",
      accessorFn: (e) => `${nameOf(e.src)} → ${nameOf(e.dst)}`,
      header: "누가 → 누구",
      sortFn: "alphanumeric",
    },
    {
      id: "relation",
      accessorKey: "relation",
      header: "관계",
      sortFn: "alphanumeric",
      cell: ({ row }) => (
        <div className="flex flex-col">
          <span className="font-medium">{row.original.relation}</span>
          {row.original.description && (
            <span className="text-xs text-muted-foreground">{row.original.description}</span>
          )}
        </div>
      ),
    },
    {
      id: "affinity",
      accessorFn: (e) => e.affinity ?? -1000,
      header: "호감도",
      sortFn: "basic",
      cell: ({ row }) => formatAffinity(row.original.affinity) ?? "—",
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      cell: ({ row }) => {
        const e = row.original;
        const label = `${nameOf(e.src)} → ${nameOf(e.dst)}`;
        return (
          <Actions
            label={label}
            onEdit={() => setEditing((cur) => (cur === e.id ? null : e.id))}
            onDelete={() => remove("canon_edges", e.id, label)}
          />
        );
      },
    },
  ];
  return (
    <Section
      title="관계"
      description="누가 누구를 어떻게 생각하는지 — 대화하며 AI가 바꿔 가는 출발점이에요. 호감도는 -100~100({{user}} → 누구는 숫자 없음). {{user}}와 캐릭터가 어떤 사이인지는 작품의 관계 칸에 적어요."
      addLabel="관계 추가"
      adding={adding}
      onAdd={() => setAdding((v) => !v)}
      form={
        <EdgeForm
          isNew
          nodes={nodes}
          initial={{ src: "", dst: "", relation: "", description: "", affinity: null }}
          onCancel={() => setAdding(false)}
          onSave={async (v) => {
            const failed = await save("canon_edges", null, v);
            if (!failed) setAdding(false);
            return failed;
          }}
        />
      }
    >
      <DataTable
        label="원작 관계"
        testId="canon-edges"
        data={canon.edges}
        columns={columns}
        filters={[]}
        expandedId={editing}
        empty="아직 없어요."
        renderExpanded={(e) => (
          <EdgeForm
            isNew={false}
            nodes={nodes}
            initial={{ ...e }}
            onCancel={() => setEditing(null)}
            onSave={async (v) => {
              const failed = await save("canon_edges", e.id, v);
              if (!failed) setEditing(null);
              return failed;
            }}
          />
        )}
      />
    </Section>
  );
}

function MemoriesSection({
  canon,
  nodes,
  nameOf,
  save,
  remove,
}: {
  canon: Canon;
  nodes: NodeOption[];
  nameOf: (id: string) => string;
  save: SaveFn;
  remove: RemoveFn;
}) {
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState<string | null>(null);
  const columns: Columns<CanonMemory> = [
    { id: "content", accessorKey: "content", header: "기억", sortFn: "alphanumeric" },
    {
      id: "kind",
      accessorKey: "kind",
      header: "종류",
      sortFn: "alphanumeric",
      cell: ({ row }) => MEMORY_KIND_LABEL[row.original.kind] ?? row.original.kind,
    },
    {
      id: "importance",
      accessorKey: "importance",
      header: "중요도",
      sortFn: "basic",
      sortDescFirst: true,
    },
    {
      id: "subjects",
      accessorFn: (m) => m.subjects.map(nameOf).join(", "),
      header: "누구·무엇",
      sortFn: "alphanumeric",
    },
    {
      id: "knowers",
      accessorFn: (m) => (m.knowers === null ? "모두" : m.knowers.map(nameOf).join(", ")),
      header: "아는 사람",
      sortFn: "alphanumeric",
    },
    {
      id: "actions",
      header: "",
      enableSorting: false,
      cell: ({ row }) => {
        const m = row.original;
        return (
          <Actions
            label={m.content.slice(0, 20)}
            onEdit={() => setEditing((cur) => (cur === m.id ? null : m.id))}
            onDelete={() => remove("canon_memories", m.id, m.content.slice(0, 20))}
          />
        );
      },
    },
  ];
  const toData = (v: {
    content: string;
    kind: string;
    importance: number;
    subjects: string[];
    knowledge: "everyone" | "scoped";
    knowers: string[];
  }) => ({
    content: v.content,
    kind: v.kind,
    importance: v.importance,
    subjects: v.subjects,
    knowledge: v.knowledge,
    knowers: v.knowledge === "scoped" ? v.knowers : [],
  });
  return (
    <Section
      title="기억"
      description="이야기가 시작될 때 이미 있는 사실·약속·비밀. 아는 사람을 고르면 그 사람만 알아요. 대화와 관련 있을 때만 떠올리니, 늘 지켜야 할 세계 규칙은 작품의 세계관에 적어요."
      addLabel="기억 추가"
      adding={adding}
      onAdd={() => setAdding((v) => !v)}
      form={
        <MemoryForm
          withRoomFields={false}
          nodes={nodes}
          initial={{
            content: "",
            kind: "fact",
            importance: 3,
            knowledge: "everyone",
            subjects: [],
            knowers: [],
          }}
          onCancel={() => setAdding(false)}
          onSave={async (v) => {
            const failed = await save("canon_memories", null, toData(v));
            if (!failed) setAdding(false);
            return failed;
          }}
        />
      }
    >
      <DataTable
        label="원작 기억"
        testId="canon-memories"
        data={canon.memories}
        columns={columns}
        filters={[]}
        expandedId={editing}
        empty="아직 없어요."
        renderExpanded={(m) => (
          <MemoryForm
            withRoomFields={false}
            nodes={nodes}
            initial={{
              content: m.content,
              kind: m.kind,
              importance: m.importance,
              knowledge: m.knowers === null ? "everyone" : "scoped",
              subjects: m.subjects,
              knowers: m.knowers ?? [],
            }}
            onCancel={() => setEditing(null)}
            onSave={async (v) => {
              const failed = await save("canon_memories", m.id, toData(v));
              if (!failed) setEditing(null);
              return failed;
            }}
          />
        )}
      />
    </Section>
  );
}
