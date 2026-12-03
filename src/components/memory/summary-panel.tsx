"use client";

import { LockIcon } from "lucide-react";
import { useState, useTransition } from "react";

import { saveRoomSummary, unlockRoomSummary } from "@/app/rooms/actions";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { messagesUntilNextSummary, type MemoryView } from "@/lib/memory/view";
import { cn } from "@/lib/utils";

/**
 * 줄거리(M2-4, 묶음 B): 20메시지마다 갱신되는 요약을 보고 고친다. 고치면 잠기고, AI 요약은 제안으로만 쌓인다.
 * 묶음 C1에서 기억 표 페이지의 "줄거리" 탭으로 옮겼다.
 */
export function SummaryPanel({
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
