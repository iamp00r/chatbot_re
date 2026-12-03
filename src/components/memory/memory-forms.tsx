"use client";

import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { MEMORY_KIND_LABEL, NODE_KIND_LABEL } from "@/lib/memory/view";
import { cn } from "@/lib/utils";

/**
 * 인물·관계·기억 입력 폼(M2 묶음 C1). 채팅방 기억 표(M2-6)와 작품의 원작 기억 입력(M2-14)이 같이 쓴다.
 * 값만 다루고 저장은 부르는 쪽(onSave)이 한다. onSave가 오류 문구를 돌려주면 폼 아래에 보여 준다.
 */

export type NodeOption = { id: string; name: string; kind: string };

export const SELECT_CLASS =
  "h-9 rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 dark:bg-input/30";

const PERSON_KINDS = new Set(["character", "user", "npc"]);
export const EDITABLE_NODE_KINDS = ["npc", "place", "item", "event", "group", "concept"] as const;

type SaveFn<T> = (value: T) => Promise<string | null>;

function useSave<T>(onSave: SaveFn<T>) {
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const save = (value: T) => {
    setError(null);
    startTransition(async () => {
      const failed = await onSave(value);
      if (failed) setError(failed);
    });
  };
  return { error, pending, save };
}

function FormButtons({
  pending,
  onCancel,
  label = "저장",
}: {
  pending: boolean;
  onCancel: () => void;
  label?: string;
}) {
  return (
    <div className="flex justify-end gap-2">
      <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={onCancel}>
        취소
      </Button>
      <Button type="submit" size="sm" disabled={pending}>
        {pending ? "저장하는 중…" : label}
      </Button>
    </div>
  );
}

function FormError({ error }: { error: string | null }) {
  return error ? (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  ) : null;
}

/** 여러 노드 고르기(체크 목록). 기억의 주제·아는 사람 */
function NodePicker({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: NodeOption[];
  value: string[];
  onChange: (next: string[]) => void;
}) {
  return (
    <fieldset className="flex flex-col gap-1">
      <legend className="text-sm font-medium">{label}</legend>
      <div className="flex flex-wrap gap-1.5">
        {options.map((n) => {
          const on = value.includes(n.id);
          return (
            <label
              key={n.id}
              className={cn(
                "flex cursor-pointer items-center gap-1 rounded-md border px-2 py-1 text-sm",
                on && "border-primary bg-primary/10",
              )}
            >
              <input
                type="checkbox"
                className="size-3.5"
                checked={on}
                onChange={() => onChange(on ? value.filter((x) => x !== n.id) : [...value, n.id])}
              />
              {n.name}
            </label>
          );
        })}
      </div>
    </fieldset>
  );
}

// ───────────── 기억 ─────────────
export type MemoryFormValue = {
  content: string;
  kind: string;
  importance: number;
  knowledge: "everyone" | "scoped";
  subjects: string[];
  knowers: string[];
  pinned?: boolean;
  storyTime?: string | null;
};

export function MemoryForm({
  initial,
  nodes,
  onSave,
  onCancel,
  withRoomFields = true,
}: {
  initial: MemoryFormValue;
  nodes: NodeOption[];
  onSave: SaveFn<MemoryFormValue>;
  onCancel: () => void;
  /** 채팅방 기억이면 고정·이야기 속 시점도(원작 기억에는 없음) */
  withRoomFields?: boolean;
}) {
  const [v, setV] = useState(initial);
  const { error, pending, save } = useSave(onSave);
  const people = nodes.filter((n) => PERSON_KINDS.has(n.kind));
  const length = [...v.content.trim()].length;
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="기억 입력"
      onSubmit={(e) => {
        e.preventDefault();
        save(v);
      }}
    >
      <div className="flex flex-col gap-1">
        <Label htmlFor="memory-content">기억</Label>
        <Textarea
          id="memory-content"
          value={v.content}
          rows={2}
          onChange={(e) => setV({ ...v, content: e.target.value })}
          placeholder={
            withRoomFields
              ? "예: 리아는 하준에게 축제 마지막 날 시계탑에서 만나자고 약속했다"
              : "예: 리아는 {{user}}에게 축제 마지막 날 시계탑에서 만나자고 약속했다"
          }
        />
        <span
          className={cn(
            "text-right text-xs text-muted-foreground",
            length > 300 && "text-destructive",
          )}
        >
          {length} / 300
        </span>
      </div>
      <div className="flex flex-wrap gap-3">
        <label className="flex items-center gap-1.5 text-sm">
          종류
          <select
            className={SELECT_CLASS}
            value={v.kind}
            onChange={(e) => setV({ ...v, kind: e.target.value })}
          >
            {Object.entries(MEMORY_KIND_LABEL).map(([k, label]) => (
              <option key={k} value={k}>
                {label}
              </option>
            ))}
          </select>
        </label>
        <label className="flex items-center gap-1.5 text-sm">
          중요도
          <select
            className={SELECT_CLASS}
            value={v.importance}
            onChange={(e) => setV({ ...v, importance: Number(e.target.value) })}
          >
            {[5, 4, 3, 2, 1].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {withRoomFields && (
          <>
            <label className="flex items-center gap-1.5 text-sm">
              <input
                type="checkbox"
                checked={v.pinned ?? false}
                onChange={(e) => setV({ ...v, pinned: e.target.checked })}
              />
              늘 넣기(고정)
            </label>
            <label className="flex items-center gap-1.5 text-sm">
              시점
              <Input
                className="h-9 w-32"
                value={v.storyTime ?? ""}
                maxLength={40}
                placeholder="축제 이틀 전"
                onChange={(e) => setV({ ...v, storyTime: e.target.value })}
              />
            </label>
          </>
        )}
      </div>
      <NodePicker
        label="누구·무엇에 대한 기억"
        options={nodes}
        value={v.subjects}
        onChange={(subjects) => setV({ ...v, subjects })}
      />
      <fieldset className="flex flex-col gap-1">
        <legend className="text-sm font-medium">아는 사람</legend>
        <div className="flex gap-3 text-sm">
          <label className="flex items-center gap-1">
            <input
              type="radio"
              checked={v.knowledge === "everyone"}
              onChange={() => setV({ ...v, knowledge: "everyone" })}
            />
            모두 앎
          </label>
          <label className="flex items-center gap-1">
            <input
              type="radio"
              checked={v.knowledge === "scoped"}
              onChange={() => setV({ ...v, knowledge: "scoped" })}
            />
            고른 사람만
          </label>
        </div>
        {v.knowledge === "scoped" && (
          <NodePicker
            label="아는 사람 고르기"
            options={people}
            value={v.knowers}
            onChange={(knowers) => setV({ ...v, knowers })}
          />
        )}
      </fieldset>
      <FormError error={error} />
      <FormButtons pending={pending} onCancel={onCancel} />
    </form>
  );
}

// ───────────── 인물·장소 ─────────────
export type NodeFormValue = {
  name: string;
  kind: string;
  aliases: string[];
  summary: string;
  attributes?: Record<string, string>;
};

/** "키: 값" 줄 ↔ 속성 객체 */
export function attributesToText(a: Record<string, string> | undefined): string {
  return Object.entries(a ?? {})
    .map(([k, v]) => `${k}: ${v}`)
    .join("\n");
}
export function textToAttributes(text: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of text.split("\n")) {
    const i = line.indexOf(":");
    if (i <= 0) continue;
    const k = line.slice(0, i).trim();
    const v = line.slice(i + 1).trim();
    if (k) out[k] = v;
  }
  return out;
}
export function splitAliases(text: string): string[] {
  return [
    ...new Set(
      text
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean),
    ),
  ];
}

export function NodeForm({
  initial,
  onSave,
  onCancel,
  withAttributes = true,
  withSummary = true,
  fixedName,
}: {
  initial: NodeFormValue;
  onSave: SaveFn<NodeFormValue>;
  onCancel: () => void;
  /** 채팅방 노드만 속성(외형·지금 상태 등)이 있다 */
  withAttributes?: boolean;
  /** 원작의 캐릭터·{{user}}는 설명을 캐릭터 설정·페르소나 설명에 둔다(C1 검수) — 이미 쓴 설명이 있을 때만 보인다 */
  withSummary?: boolean;
  /** 이름을 여기서 정하지 않는 노드(원작의 캐릭터·{{user}}): 이름 대신 보여 줄 안내 */
  fixedName?: string;
}) {
  const fixedKind = initial.kind === "character" || initial.kind === "user";
  const [name, setName] = useState(initial.name);
  const [kind, setKind] = useState(initial.kind);
  const [aliases, setAliases] = useState(initial.aliases.join(", "));
  const [summary, setSummary] = useState(initial.summary);
  const [attrs, setAttrs] = useState(attributesToText(initial.attributes));
  const { error, pending, save } = useSave(onSave);
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="인물·장소 입력"
      onSubmit={(e) => {
        e.preventDefault();
        save({
          name,
          kind,
          aliases: splitAliases(aliases),
          summary,
          ...(withAttributes ? { attributes: textToAttributes(attrs) } : {}),
        });
      }}
    >
      <div className="flex flex-wrap gap-3">
        {fixedName ? (
          <div className="flex flex-1 flex-col gap-1 text-sm">
            이름
            <span className="flex h-9 items-center gap-2">
              <span className="font-medium">{name}</span>
              <span className="text-xs text-muted-foreground">{fixedName}</span>
            </span>
          </div>
        ) : (
          <label className="flex flex-1 flex-col gap-1 text-sm">
            이름
            <Input value={name} maxLength={40} onChange={(e) => setName(e.target.value)} />
          </label>
        )}
        <label className="flex flex-col gap-1 text-sm">
          종류
          {fixedKind ? (
            <span className="flex h-9 items-center text-muted-foreground">
              {kind === "user" && fixedName ? "페르소나" : NODE_KIND_LABEL[kind]}
            </span>
          ) : (
            <select className={SELECT_CLASS} value={kind} onChange={(e) => setKind(e.target.value)}>
              {EDITABLE_NODE_KINDS.map((k) => (
                <option key={k} value={k}>
                  {NODE_KIND_LABEL[k]}
                </option>
              ))}
            </select>
          )}
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        별칭(쉼표로 구분)
        <Input
          value={aliases}
          onChange={(e) => setAliases(e.target.value)}
          placeholder={kind === "user" ? "손님, 단골" : "리아쨩, 꽃집 딸"}
        />
      </label>
      {withSummary && (
        <label className="flex flex-col gap-1 text-sm">
          설명
          <Textarea
            value={summary}
            rows={2}
            maxLength={300}
            onChange={(e) => setSummary(e.target.value)}
          />
        </label>
      )}
      {withAttributes && (
        <label className="flex flex-col gap-1 text-sm">
          속성(한 줄에 “이름: 값”)
          <Textarea
            value={attrs}
            rows={2}
            onChange={(e) => setAttrs(e.target.value)}
            placeholder={"머리: 짧은 갈색\n지금: 감기 기운"}
          />
        </label>
      )}
      <FormError error={error} />
      <FormButtons pending={pending} onCancel={onCancel} />
    </form>
  );
}

// ───────────── 관계 ─────────────
export type EdgeFormValue = {
  src: string;
  dst: string;
  relation: string;
  description: string;
  affinity: number | null;
};

export function EdgeForm({
  initial,
  nodes,
  isNew,
  onSave,
  onCancel,
}: {
  initial: EdgeFormValue;
  nodes: NodeOption[];
  /** 새 관계만 누가 → 누구를 고른다(고칠 때는 관계 이름·설명·호감도만) */
  isNew: boolean;
  onSave: SaveFn<EdgeFormValue>;
  onCancel: () => void;
}) {
  const [v, setV] = useState(initial);
  const { error, pending, save } = useSave(onSave);
  const srcIsUser = nodes.find((n) => n.id === v.src)?.kind === "user";
  const nameOf = (id: string) => nodes.find((n) => n.id === id)?.name ?? "?";
  return (
    <form
      className="flex flex-col gap-3"
      aria-label="관계 입력"
      onSubmit={(e) => {
        e.preventDefault();
        save({ ...v, affinity: srcIsUser ? null : v.affinity });
      }}
    >
      {isNew ? (
        <div className="flex flex-wrap items-center gap-2 text-sm">
          <select
            aria-label="누가"
            className={SELECT_CLASS}
            value={v.src}
            onChange={(e) => setV({ ...v, src: e.target.value })}
          >
            <option value="">누가</option>
            {nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
          →
          <select
            aria-label="누구에게"
            className={SELECT_CLASS}
            value={v.dst}
            onChange={(e) => setV({ ...v, dst: e.target.value })}
          >
            <option value="">누구에게</option>
            {nodes.map((n) => (
              <option key={n.id} value={n.id}>
                {n.name}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="text-sm">
          {nameOf(v.src)} → {nameOf(v.dst)}
        </p>
      )}
      <div className="flex flex-wrap gap-3">
        <label className="flex flex-1 flex-col gap-1 text-sm">
          관계
          <Input
            value={v.relation}
            maxLength={30}
            placeholder="소꿉친구"
            onChange={(e) => setV({ ...v, relation: e.target.value })}
          />
        </label>
        <label className="flex w-28 flex-col gap-1 text-sm">
          호감도
          {srcIsUser ? (
            <span className="flex h-9 items-center text-xs text-muted-foreground">
              {nameOf(v.src)} → 누구는 숫자 없음
            </span>
          ) : (
            <Input
              type="number"
              min={-100}
              max={100}
              step={5}
              value={v.affinity ?? ""}
              placeholder="없음"
              onChange={(e) =>
                setV({ ...v, affinity: e.target.value === "" ? null : Number(e.target.value) })
              }
            />
          )}
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm">
        설명
        <Input
          value={v.description}
          maxLength={150}
          placeholder="어릴 적 약속을 기억함"
          onChange={(e) => setV({ ...v, description: e.target.value })}
        />
      </label>
      <FormError error={error} />
      <FormButtons pending={pending} onCancel={onCancel} />
    </form>
  );
}
