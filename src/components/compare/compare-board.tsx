"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import {
  deleteComparison,
  revealComparison,
  runCompareTurn,
  saveCompareNote,
  saveCompareScore,
} from "@/app/compare/actions";
import { Narration } from "@/components/chat/narration";
import { ReplyStateBar } from "@/components/chat/reply-state-bar";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { splitReplyState } from "@/lib/chat/reply-state";
import { candidateName, SCORE_FIELDS, type ScoreKey } from "@/lib/compare/compare";
import { cn } from "@/lib/utils";

/** 화면에 넘기는 답. 공개 전에는 model이 null(블라인드) */
export type BoardReply = {
  turn: number;
  label: string;
  model: string | null;
  content: string;
  error: string | null;
  ttftMs: number | null;
  totalMs: number | null;
  outputTokens: number | null;
  note: string | null;
} & Record<ScoreKey, number | null>;

const MAX_USER_CHARS = 2000;
const sec = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(1)}초`);
const key = (turn: number, label: string) => `${turn}-${label}`;

/**
 * 모델 블라인드 비교 화면(M1-13): 턴마다 내 대사 → 후보 답(A·B·C…)을 나란히, 답마다 점수 1~5.
 * 아래 입력칸에는 대본의 다음 대사가 미리 들어 있고 고쳐 보낼 수 있다.
 */
export function CompareBoard({
  comparisonId,
  revealed,
  labels,
  intro,
  characterName,
  script,
  turns,
  replies,
}: {
  comparisonId: string;
  revealed: boolean;
  labels: string[];
  intro: { role: "narrator" | "character"; content: string }[];
  characterName: string;
  script: string[];
  turns: { turn: number; userContent: string }[];
  replies: BoardReply[];
}) {
  const router = useRouter();
  const nextTurn = (turns.at(-1)?.turn ?? 0) + 1;
  const done = nextTurn > script.length;
  const [draft, setDraft] = useState(script[nextTurn - 1] ?? "");
  const [draftFor, setDraftFor] = useState(nextTurn);
  const [sending, startSending] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<"reveal" | "delete" | null>(null);
  const [busy, startBusy] = useTransition();

  // 턴이 넘어가면 다음 대본 줄로 바꾼다(렌더 중 상태 맞추기)
  if (draftFor !== nextTurn) {
    setDraftFor(nextTurn);
    setDraft(script[nextTurn - 1] ?? "");
  }

  const byKey = new Map(replies.map((r) => [key(r.turn, r.label), r]));
  const unscored = replies.filter(
    (r) => !r.error && SCORE_FIELDS.some((f) => r[f.key] === null),
  ).length;

  const send = () => {
    setError(null);
    startSending(async () => {
      const result = await runCompareTurn(comparisonId, draft);
      if (result.error) setError(result.error);
      router.refresh();
    });
  };

  const doConfirm = () => {
    const kind = confirm;
    startBusy(async () => {
      const result =
        kind === "reveal"
          ? await revealComparison(comparisonId)
          : await deleteComparison(comparisonId);
      if (result?.error) setError(result.error);
      setConfirm(null);
      router.refresh();
      // 공개하면 맨 위의 결과 표를 바로 보게 한다
      if (kind === "reveal" && !result?.error) window.scrollTo({ top: 0 });
    });
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-2 rounded-lg bg-muted/40 p-4 text-sm">
        <h2 className="text-xs font-medium text-muted-foreground">첫 장면</h2>
        {intro.map((line, i) => (
          <div key={i}>
            {line.role === "character" && <span className="font-medium">{characterName}: </span>}
            <Narration text={line.content} className="inline" />
          </div>
        ))}
      </section>

      {turns.map((t) => (
        <section key={t.turn} aria-label={`턴 ${t.turn}`} className="flex flex-col gap-3">
          <div className="flex items-start gap-3">
            <span className="mt-1 shrink-0 text-xs font-medium text-muted-foreground">
              턴 {t.turn}
            </span>
            <div className="rounded-2xl bg-primary px-4 py-2 text-primary-foreground">
              <Narration text={t.userContent} tone="primary" />
            </div>
          </div>
          <div className={cn("grid gap-3", labels.length > 1 && "md:grid-cols-2")}>
            {labels.map((label) => {
              const r = byKey.get(key(t.turn, label));
              return r ? (
                <ReplyCard key={label} comparisonId={comparisonId} reply={r} locked={revealed} />
              ) : (
                <div
                  key={label}
                  className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground"
                >
                  {label}: 답 없음
                </div>
              );
            })}
          </div>
        </section>
      ))}

      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}

      {!revealed && !done && (
        <section aria-label="다음 대사" className="flex flex-col gap-2 rounded-lg border p-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-medium">
              턴 {nextTurn} / {script.length} — 내 대사 (대본, 고쳐서 보내도 돼요)
            </h2>
            {draft !== script[nextTurn - 1] && (
              <Button
                variant="ghost"
                size="sm"
                onClick={() => setDraft(script[nextTurn - 1] ?? "")}
              >
                대본으로 되돌리기
              </Button>
            )}
          </div>
          <Textarea
            aria-label="내 대사"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={MAX_USER_CHARS}
            rows={3}
            disabled={sending}
          />
          <Button className="self-end" onClick={send} disabled={sending || draft.trim() === ""}>
            {sending ? `${labels.length}개 모델이 답하는 중…` : "모두에게 보내기"}
          </Button>
        </section>
      )}

      {!revealed && done && (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          {script.length}턴을 모두 마쳤어요. 점수를 다 매겼으면 결과를 공개하세요.
        </p>
      )}

      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        {!revealed && (
          <Button
            variant="secondary"
            disabled={turns.length === 0 || busy}
            onClick={() => setConfirm("reveal")}
          >
            결과 공개
          </Button>
        )}
        <Button variant="ghost" disabled={busy} onClick={() => setConfirm("delete")}>
          이 비교 지우기
        </Button>
        {!revealed && unscored > 0 && (
          <span className="text-sm text-muted-foreground">점수를 다 안 매긴 답 {unscored}개</span>
        )}
      </div>

      <Dialog open={confirm !== null} onOpenChange={(open) => !open && setConfirm(null)}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle>
              {confirm === "reveal" ? "결과를 공개할까요?" : "비교를 지울까요?"}
            </DialogTitle>
            <DialogDescription>
              {confirm === "reveal"
                ? `어떤 이름표가 어느 모델인지 보여 줘요. 공개한 뒤에는 점수를 고치거나 턴을 더 보낼 수 없어요.${
                    unscored > 0 ? ` 아직 점수를 다 안 매긴 답이 ${unscored}개 있어요.` : ""
                  }`
                : "대사·답·점수가 모두 지워져요. 모델 호출 기록(사용량)은 남아요."}
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="ghost" onClick={() => setConfirm(null)} disabled={busy}>
              취소
            </Button>
            <Button
              variant={confirm === "delete" ? "destructive" : "default"}
              onClick={doConfirm}
              disabled={busy}
            >
              {confirm === "reveal" ? "공개" : "지우기"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function ReplyCard({
  comparisonId,
  reply,
  locked,
}: {
  comparisonId: string;
  reply: BoardReply;
  locked: boolean;
}) {
  const [scores, setScores] = useState<Record<ScoreKey, number | null>>(() => ({
    score_character: reply.score_character,
    score_length: reply.score_length,
    score_immersion: reply.score_immersion,
    score_speed: reply.score_speed,
  }));
  const [note, setNote] = useState(reply.note ?? "");
  const [saved, setSaved] = useState(reply.note ?? "");
  const [error, setError] = useState<string | null>(null);

  const setScore = async (k: ScoreKey, value: number) => {
    const next = scores[k] === value ? null : value; // 같은 점수를 다시 누르면 지운다
    const prev = scores[k];
    setScores((s) => ({ ...s, [k]: next }));
    setError(null);
    const result = await saveCompareScore({
      comparisonId,
      turn: reply.turn,
      label: reply.label,
      key: k,
      value: next,
    });
    if (result.error) {
      setScores((s) => ({ ...s, [k]: prev }));
      setError(result.error);
    }
  };

  const saveNote = async () => {
    if (note === saved) return;
    const result = await saveCompareNote({
      comparisonId,
      turn: reply.turn,
      label: reply.label,
      note,
    });
    if (result.error) setError(result.error);
    else setSaved(note);
  };

  return (
    <article
      aria-label={`턴 ${reply.turn} ${reply.label}`}
      className="flex flex-col gap-3 rounded-lg border p-4"
    >
      <header className="flex items-baseline justify-between gap-2">
        <span className="font-semibold">
          {reply.label}
          {reply.model && (
            <span className="ml-2 text-sm font-normal text-muted-foreground">
              {candidateName(reply.model)}
            </span>
          )}
        </span>
        <span className="text-xs text-muted-foreground">
          첫 글자 {sec(reply.ttftMs)} · 전체 {sec(reply.totalMs)}
          {reply.outputTokens !== null && ` · ${reply.outputTokens}토큰`}
        </span>
      </header>
      {reply.error ? <p className="text-sm text-destructive">{reply.error}</p> : null}
      {reply.content && <ReplyBody content={reply.content} />}
      {!reply.error && (
        <div className="flex flex-col gap-1.5">
          {SCORE_FIELDS.map((f) => (
            <div key={f.key} className="flex items-center justify-between gap-2">
              <span className="text-sm" title={f.hint}>
                {f.label}
              </span>
              <div role="group" aria-label={`${reply.label} ${f.label}`} className="flex gap-1">
                {[1, 2, 3, 4, 5].map((v) => (
                  <button
                    key={v}
                    type="button"
                    aria-pressed={scores[f.key] === v}
                    aria-label={`${f.label} ${v}점`}
                    disabled={locked}
                    onClick={() => setScore(f.key, v)}
                    className={cn(
                      "size-8 rounded-md border text-sm transition-colors",
                      scores[f.key] === v
                        ? "border-primary bg-primary text-primary-foreground"
                        : "hover:bg-muted",
                      locked && "cursor-default opacity-70 hover:bg-transparent",
                    )}
                  >
                    {v}
                  </button>
                ))}
              </div>
            </div>
          ))}
          <Input
            aria-label={`${reply.label} 메모`}
            placeholder="메모(선택)"
            value={note}
            maxLength={500}
            disabled={locked}
            onChange={(e) => setNote(e.target.value)}
            onBlur={saveNote}
            className="mt-1 h-8 text-sm"
          />
        </div>
      )}
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </article>
  );
}

/** 후보 답: 프롬프트 v3이면 맨 앞 상태창(M2-19)을 떼어 채팅처럼 위에 보인다 */
function ReplyBody({ content }: { content: string }) {
  const { state, body } = splitReplyState(content);
  return (
    <>
      <ReplyStateBar state={state} />
      <Narration text={body} className="text-sm" />
    </>
  );
}
