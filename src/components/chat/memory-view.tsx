"use client";

import { LockIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useState, useTransition } from "react";

import {
  getRoomMemory,
  saveRoomSummary,
  unlockRoomSummary,
  type RoomMemoryResult,
} from "@/app/rooms/actions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  formatAffinity,
  jobStatusText,
  MEMORY_KIND_LABEL,
  MEMORY_STATUS_LABEL,
  messagesUntilNextExtract,
  messagesUntilNextSummary,
  NODE_KIND_LABEL,
  ORIGIN_LABEL,
  type MemoryView,
  type MemoryViewMemory,
} from "@/lib/memory/view";
import { cn } from "@/lib/utils";

type Tab = "summary" | "nodes" | "edges" | "memories";

/**
 * 기억 보기(간단, M2 묶음 A): 채팅 화면 ⋮ 메뉴에서 연다. 이 방에 쌓인 인물·관계(호감도)·기억을 읽기 전용으로.
 * 열 때마다(그리고 "새로 고침"으로) 서버 액션이 DB 함수 room_memory_view를 읽는다.
 * 묶음 C에서 정렬·필터·편집이 되는 표(M2-6)로 바뀐다.
 * "줄거리" 탭(M2-4, 묶음 B): 20메시지마다 갱신되는 요약을 보고 고친다. 고치면 잠기고, AI 요약은 제안으로만 쌓인다.
 */
export function MemoryViewDialog({ roomId, onClose }: { roomId: string; onClose: () => void }) {
  const [result, setResult] = useState<RoomMemoryResult | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [tab, setTab] = useState<Tab>("memories");
  const [showInactive, setShowInactive] = useState(false);

  useEffect(() => {
    let cancelled = false;
    getRoomMemory(roomId)
      .then((r) => !cancelled && setResult(r))
      .catch(
        () =>
          !cancelled &&
          setResult({ ok: false, error: "기억을 읽지 못했어요. 잠시 뒤 다시 시도하세요." }),
      );
    return () => {
      cancelled = true;
    };
  }, [roomId, attempt]);

  const view = result?.ok ? result.view : null;
  const activeMemories = view?.memories.filter((m) => m.status === "active") ?? [];
  const inactiveMemories = view?.memories.filter((m) => m.status !== "active") ?? [];

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90dvh] max-w-2xl flex-col gap-3 not-italic sm:p-6">
        <DialogHeader className="pr-6">
          <DialogTitle>기억 보기</DialogTitle>
          <DialogDescription>
            {view ? statusLine(view) : "대화에서 뽑은 인물·관계·기억"}
          </DialogDescription>
        </DialogHeader>

        {!result && <p className="text-sm text-muted-foreground">불러오는 중…</p>}
        {result && !result.ok && (
          <p role="alert" className="text-sm text-destructive">
            {result.error}
          </p>
        )}

        {view && (
          <>
            <div className="flex items-center gap-1" role="tablist" aria-label="기억 종류">
              {(
                [
                  ["summary", "줄거리"],
                  ["memories", `기억 ${activeMemories.length}`],
                  ["nodes", `인물·대상 ${view.nodes.length}`],
                  ["edges", `관계 ${view.edges.length}`],
                ] as const
              ).map(([key, label]) => (
                <Button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={tab === key}
                  size="sm"
                  variant={tab === key ? "secondary" : "ghost"}
                  onClick={() => setTab(key)}
                >
                  {label}
                </Button>
              ))}
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="ml-auto text-muted-foreground"
                onClick={() => {
                  setResult(null);
                  setAttempt((n) => n + 1);
                }}
              >
                <RefreshCwIcon />
                새로 고침
              </Button>
            </div>

            <div className="min-h-0 flex-1 overflow-y-auto pr-1" role="tabpanel">
              {tab === "summary" && (
                <SummaryPanel
                  roomId={roomId}
                  view={view}
                  onChanged={() => setAttempt((n) => n + 1)}
                />
              )}
              {tab === "memories" && (
                <MemoryList
                  active={activeMemories}
                  inactive={inactiveMemories}
                  showInactive={showInactive}
                  onToggleInactive={() => setShowInactive((v) => !v)}
                />
              )}
              {tab === "nodes" && <NodeList view={view} />}
              {tab === "edges" && <EdgeList view={view} />}
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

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

function SummaryPanel({
  roomId,
  view,
  onChanged,
}: {
  roomId: string;
  view: MemoryView;
  onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(view.summary);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const left = messagesUntilNextSummary(view);
  const length = [...draft].length;

  function save() {
    setError(null);
    startTransition(async () => {
      const r = await saveRoomSummary(roomId, draft);
      if (!r.ok) return setError(r.error);
      setEditing(false);
      onChanged();
    });
  }
  function unlock() {
    setError(null);
    startTransition(async () => {
      const r = await unlockRoomSummary(roomId);
      if (!r.ok) return setError(r.error);
      onChanged();
    });
  }

  return (
    <div className="flex flex-col gap-3" data-testid="memory-summary">
      <p className="text-xs text-muted-foreground">
        {view.summaryUptoSeq > 0
          ? `${view.summaryUptoSeq}번 메시지까지 반영`
          : "아직 AI가 요약하지 않았어요"}
        {" · "}
        {left > 0 ? `메시지 ${left}개 더 쌓이면 다시 요약` : "다음 답 뒤에 요약"}
        {view.summaryLocked && (
          <>
            {" · "}
            <LockIcon className="inline size-3" aria-hidden /> 직접 고쳐 잠김 — AI 요약은 제안으로만
          </>
        )}
      </p>
      {editing ? (
        <div className="flex flex-col gap-2">
          <Textarea
            aria-label="줄거리"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            rows={8}
            className="text-sm"
          />
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "text-xs text-muted-foreground tabular-nums",
                length > 800 && "text-destructive",
              )}
            >
              {length.toLocaleString()} / 800
            </span>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              className="ml-auto"
              disabled={pending}
              onClick={() => {
                setDraft(view.summary);
                setEditing(false);
              }}
            >
              취소
            </Button>
            <Button type="button" size="sm" disabled={pending || length > 800} onClick={save}>
              저장하고 잠그기
            </Button>
          </div>
        </div>
      ) : (
        <>
          {view.summary ? (
            <p className="text-sm whitespace-pre-wrap">{view.summary}</p>
          ) : (
            <p className="text-sm text-muted-foreground">
              아직 줄거리가 없어요. 대화가 20메시지 쌓일 때마다 요약해요.
            </p>
          )}
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              onClick={() => {
                setDraft(view.summary);
                setEditing(true);
              }}
            >
              고치기
            </Button>
            {view.summaryLocked && (
              <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={unlock}>
                잠금 풀기{view.summaryProposal ? "(AI 제안으로 바꾸기)" : ""}
              </Button>
            )}
          </div>
        </>
      )}
      {view.summaryLocked && view.summaryProposal && !editing && (
        <div className="flex flex-col gap-1 rounded-md border border-dashed p-2">
          <span className="text-xs font-medium text-muted-foreground">AI 제안 (적용 안 됨)</span>
          <p className="text-xs whitespace-pre-wrap text-muted-foreground">
            {view.summaryProposal}
          </p>
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}

function Badge({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <span
      className={cn(
        "inline-flex shrink-0 items-center gap-0.5 rounded-sm border px-1 text-[11px] leading-4 text-muted-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

function Seqs({ seqs }: { seqs: number[] }) {
  if (!seqs.length) return null;
  return <span className="text-[11px] text-muted-foreground">#{seqs.join(", #")}</span>;
}

function Locked({ locked }: { locked: boolean }) {
  return locked ? (
    <LockIcon className="size-3 shrink-0 text-muted-foreground" aria-label="잠김" />
  ) : null;
}

function MemoryList({
  active,
  inactive,
  showInactive,
  onToggleInactive,
}: {
  active: MemoryViewMemory[];
  inactive: MemoryViewMemory[];
  showInactive: boolean;
  onToggleInactive: () => void;
}) {
  if (!active.length && !inactive.length) {
    return (
      <p className="text-sm text-muted-foreground">
        아직 뽑힌 기억이 없어요. 대화가 6메시지 쌓일 때마다 정리해요.
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <ul className="flex flex-col divide-y" data-testid="memory-list">
        {active.map((m) => (
          <MemoryRow key={m.id} m={m} />
        ))}
      </ul>
      {inactive.length > 0 && (
        <div>
          <Button
            type="button"
            variant="link"
            size="sm"
            className="px-0"
            onClick={onToggleInactive}
          >
            {showInactive ? "대체·무효 기억 숨기기" : `대체·무효 기억 ${inactive.length}개 보기`}
          </Button>
          {showInactive && (
            <ul className="flex flex-col divide-y opacity-60">
              {inactive.map((m) => (
                <MemoryRow key={m.id} m={m} />
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}

function MemoryRow({ m }: { m: MemoryViewMemory }) {
  return (
    <li className="flex flex-col gap-1 py-2">
      <div className="flex flex-wrap items-center gap-1">
        <Badge>{MEMORY_KIND_LABEL[m.kind] ?? m.kind}</Badge>
        <Badge>중요도 {m.importance}</Badge>
        {m.status !== "active" && <Badge>{MEMORY_STATUS_LABEL[m.status]}</Badge>}
        <Badge>{ORIGIN_LABEL[m.origin] ?? m.origin}</Badge>
        <Locked locked={m.locked} />
        <Seqs seqs={m.sourceSeqs} />
      </div>
      <p className={cn("text-sm", m.status !== "active" && "line-through")}>{m.content}</p>
      <p className="text-xs text-muted-foreground">
        {m.subjects.length > 0 && <>주제: {m.subjects.join(", ")} · </>}
        아는 사람: {m.knowledge === "everyone" ? "모두" : m.knowers.join(", ") || "없음"}
        {m.storyTime && <> · 시점: {m.storyTime}</>}
      </p>
    </li>
  );
}

function NodeList({ view }: { view: MemoryView }) {
  return (
    <ul className="flex flex-col divide-y" data-testid="memory-nodes">
      {view.nodes.map((n) => (
        <li key={n.id} className="flex flex-col gap-1 py-2">
          <div className="flex flex-wrap items-center gap-1">
            <span className="text-sm font-medium">{n.name}</span>
            <Badge>{NODE_KIND_LABEL[n.kind] ?? n.kind}</Badge>
            <Badge>{ORIGIN_LABEL[n.origin] ?? n.origin}</Badge>
            <Locked locked={n.locked} />
            <Seqs seqs={n.sourceSeqs} />
          </div>
          {n.aliases.length > 0 && (
            <p className="text-xs text-muted-foreground">별칭: {n.aliases.join(", ")}</p>
          )}
          {n.summary && <p className="text-sm">{n.summary}</p>}
          {Object.keys(n.attributes).length > 0 && (
            <p className="text-xs text-muted-foreground">
              {Object.entries(n.attributes)
                .map(([k, v]) => `${k}: ${v}`)
                .join(" · ")}
            </p>
          )}
        </li>
      ))}
    </ul>
  );
}

function EdgeList({ view }: { view: MemoryView }) {
  if (!view.edges.length) {
    return <p className="text-sm text-muted-foreground">아직 정리된 관계가 없어요.</p>;
  }
  return (
    <ul className="flex flex-col divide-y" data-testid="memory-edges">
      {view.edges.map((e) => {
        const aff = formatAffinity(e.affinity);
        return (
          <li key={e.id} className="flex flex-col gap-1 py-2">
            <div className="flex flex-wrap items-center gap-1">
              <span className="text-sm">
                {e.srcName} → {e.dstName}: <span className="font-medium">{e.relation}</span>
              </span>
              {aff && (
                <Badge
                  className={cn(
                    e.affinity! > 0 && "border-emerald-300 text-emerald-700 dark:text-emerald-400",
                    e.affinity! < 0 && "border-rose-300 text-rose-700 dark:text-rose-400",
                  )}
                >
                  호감 {aff}
                </Badge>
              )}
              <Badge>{ORIGIN_LABEL[e.origin] ?? e.origin}</Badge>
              <Locked locked={e.locked} />
              <Seqs seqs={e.sourceSeqs} />
            </div>
            {e.description && <p className="text-xs text-muted-foreground">{e.description}</p>}
          </li>
        );
      })}
    </ul>
  );
}
