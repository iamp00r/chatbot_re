"use client";

import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useState } from "react";

import { getPromptTrace, type PromptTraceResult } from "@/app/rooms/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { traceToText, type PromptTrace, type UsedMemories } from "@/lib/chat/trace";
import { cn } from "@/lib/utils";

/**
 * 프롬프트 검사기 (M1-10, F-AD-2). 캐릭터 답의 "프롬프트 보기"로 연다.
 * 그 답을 만들 때 모델에 실제로 보낸 내용(시스템 지시문 + 메시지 순서대로)과 토큰·지연·끝난 이유·예상 비용,
 * 맨 위에 이번 답에 쓰인 기억·관계 목록(M2-11, F-ME-9 — 넣은 순서 = 점수순, 지금 무효화됐으면 표시).
 * 열 때마다 서버 액션으로 `generation_logs`를 읽는다(RLS: 내 방 것만).
 * 부모는 열 때만 이 컴포넌트를 그린다 → 열 때마다 새로 읽는다.
 */
export function PromptInspector({
  roomId,
  messageId,
  onClose,
}: {
  roomId: string;
  messageId: string;
  onClose: () => void;
}) {
  const [result, setResult] = useState<PromptTraceResult | null>(null);
  /** "다시 불러오기"를 누를 때마다 늘려 다시 읽는다(답 직후엔 기록이 아직 저장 중일 수 있다) */
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let cancelled = false;
    getPromptTrace(roomId, messageId)
      .then((r) => {
        if (!cancelled) setResult(r);
      })
      .catch(() => {
        if (!cancelled)
          setResult({ ok: false, error: "기록을 읽지 못했어요. 잠시 뒤 다시 시도하세요." });
      });
    return () => {
      cancelled = true;
    };
  }, [roomId, messageId, attempt]);

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="flex max-h-[90dvh] max-w-3xl flex-col gap-3 not-italic sm:p-6">
        <DialogHeader className="pr-6">
          <DialogTitle>프롬프트 보기</DialogTitle>
          <DialogDescription>
            {result?.ok
              ? `${result.trace.model} · ${formatTime(result.trace.createdAt)}`
              : "이 답을 만들 때 모델에 보낸 내용과 토큰·지연"}
          </DialogDescription>
        </DialogHeader>
        {result === null ? (
          <p className="text-sm text-muted-foreground" role="status">
            불러오는 중…
          </p>
        ) : result.ok ? (
          <TraceBody trace={result.trace} used={result.used} />
        ) : (
          <div className="flex flex-col items-start gap-2">
            <p role="alert" className="text-sm text-destructive">
              {result.error}
            </p>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => {
                setResult(null);
                setAttempt((n) => n + 1);
              }}
            >
              다시 불러오기
            </Button>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}

function TraceBody({ trace, used }: { trace: PromptTrace; used: UsedMemories | null }) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(traceToText(trace));
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // 클립보드 권한이 없으면 아무것도 하지 않는다(글은 화면에서 직접 고를 수 있다)
    }
  }

  return (
    <div className="flex min-h-0 flex-col gap-3">
      <UsedMemoryList used={used} cueHits={trace.injectedMemoryCues} />
      <dl
        aria-label="토큰과 지연"
        className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-md border p-3 text-sm sm:grid-cols-4"
      >
        <Stat label="입력 토큰" value={formatTokens(trace.inputTokens)}>
          {trace.cachedTokens ? (
            <span className="text-xs text-muted-foreground">
              캐시 {trace.cachedTokens.toLocaleString()}
            </span>
          ) : null}
        </Stat>
        <Stat label="출력 토큰" value={formatTokens(trace.outputTokens)} />
        <Stat label="첫 토큰" value={formatMs(trace.ttftMs)} />
        <Stat label="전체 시간" value={formatMs(trace.totalMs)} />
        <Stat label="입력 근사치" value={`약 ${trace.estimatedInputTokens.toLocaleString()}`} />
        <Stat label="끝난 이유" value={finishLabel(trace.finishReason)} />
        <Stat label="예상 비용" value={formatCost(trace.estimatedCostUsd)} />
        <Stat label="메시지" value={`${trace.messages.length}개`} />
      </dl>
      {trace.error && (
        <p className="rounded-md border border-destructive/40 p-2 text-xs break-all text-destructive">
          {trace.error}
        </p>
      )}
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-medium">보낸 프롬프트 (순서대로)</h3>
        <Button type="button" variant="outline" size="sm" onClick={() => void copy()}>
          {copied ? <CheckIcon /> : <CopyIcon />}
          {copied ? "복사했어요" : "전체 복사"}
        </Button>
      </div>
      <ol
        aria-label="보낸 프롬프트"
        className="flex min-h-0 flex-1 flex-col gap-2 overflow-y-auto rounded-md border p-2"
      >
        {trace.instructions && <PromptBlock role="system" text={trace.instructions} />}
        {trace.messages.map((m, i) => (
          <PromptBlock key={i} role={m.role} text={m.text} />
        ))}
      </ol>
    </div>
  );
}

const MEMORY_KIND: Record<string, string> = {
  fact: "사실",
  event: "사건",
  promise: "약속",
  secret: "비밀",
  preference: "취향",
  status: "상태",
  thread: "미해결 일",
};
const STATUS_LABEL: Record<string, string> = { superseded: "바뀜", invalidated: "무효" };

/** 이번 답에 쓰인 기억(M2-11). 접어 두지 않는다 — 몇 개 안 되고, 이 대화 상자를 여는 주된 이유 중 하나 */
function UsedMemoryList({
  used,
  cueHits,
}: {
  used: UsedMemories | null;
  /** 검색 단서로 뽑힌 기억(M2-17) — 이름이 안 나와도 단서 낱말로 점수가 오른 것 */
  cueHits: Record<string, string[]>;
}) {
  if (used === null) {
    return <p className="text-sm text-muted-foreground">쓰인 기억을 읽지 못했어요.</p>;
  }
  const total = used.memories.length + used.edges.length;
  return (
    <section aria-label="이번 답에 쓰인 기억" className="flex flex-col gap-2 rounded-md border p-3">
      <h3 className="text-sm font-medium">
        이번 답에 쓰인 기억{" "}
        <span className="font-normal text-muted-foreground">
          {total === 0
            ? "· 없음"
            : `· 기억 ${used.memories.length}개 · 관계 ${used.edges.length}개`}
        </span>
      </h3>
      {total === 0 ? (
        <p className="text-xs text-muted-foreground">
          아직 쌓인 기억이 없거나, 이 답은 기억 기능 전에 만들어졌어요. 줄거리 요약은 아래
          프롬프트의 &lt;기억&gt; 부분에서 볼 수 있어요.
        </p>
      ) : (
        <ul className="flex max-h-48 flex-col gap-1 overflow-y-auto text-xs">
          {used.edges.map((e) => (
            <li key={e.id} className="flex flex-wrap items-baseline gap-x-1">
              <span className="text-muted-foreground">관계</span>
              <span>
                {e.srcName} → {e.dstName}: {e.relation}
                {e.affinity !== null && ` (호감 ${e.affinity > 0 ? "+" : ""}${e.affinity})`}
              </span>
              <StatusBadge status={e.status} />
            </li>
          ))}
          {used.memories.map((m) => (
            <li key={m.id} className="flex flex-wrap items-baseline gap-x-1">
              <span className="text-muted-foreground">
                {MEMORY_KIND[m.kind] ?? m.kind}·{m.importance}
              </span>
              <span>{m.content}</span>
              {cueHits[m.id]?.length ? (
                <span
                  data-testid="cue-hit"
                  className="rounded bg-primary/10 px-1 text-[10px] text-primary"
                >
                  단서 {cueHits[m.id].map((c) => `‘${c}’`).join(" ")}로 뽑힘
                </span>
              ) : null}
              <StatusBadge status={m.status} />
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function StatusBadge({ status }: { status: string }) {
  const label = STATUS_LABEL[status];
  if (!label) return null;
  return (
    <span className="rounded bg-muted px-1 text-[10px] text-muted-foreground">지금은 {label}</span>
  );
}

function Stat({
  label,
  value,
  children,
}: {
  label: string;
  value: string;
  children?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="tabular-nums">
        {value} {children}
      </dd>
    </div>
  );
}

const ROLE_LABELS: Record<string, string> = {
  system: "system · 시스템 지시문",
  user: "user · 사용자 쪽",
  assistant: "assistant · 캐릭터",
  tool: "tool",
};

function PromptBlock({ role, text }: { role: string; text: string }) {
  return (
    <li
      aria-label={ROLE_LABELS[role] ?? role}
      className={cn(
        "rounded-md p-2",
        role === "system" ? "bg-muted" : role === "assistant" ? "bg-secondary/60" : "border",
      )}
    >
      <div className="mb-1 text-xs font-medium text-muted-foreground">
        {ROLE_LABELS[role] ?? role}
      </div>
      <pre className="font-sans text-xs leading-relaxed break-words whitespace-pre-wrap">
        {text}
      </pre>
    </li>
  );
}

function formatTokens(n: number | null): string {
  return n === null ? "—" : n.toLocaleString();
}

function formatMs(ms: number | null): string {
  if (ms === null) return "—";
  return ms < 1000 ? `${ms}ms` : `${(ms / 1000).toFixed(2)}초`;
}

function formatCost(usd: number | null): string {
  if (usd === null) return "—";
  if (usd === 0) return "$0";
  return usd < 0.0001 ? "$0.0001 미만" : `$${usd.toFixed(4)}`;
}

const FINISH_LABELS: Record<string, string> = {
  stop: "다 씀 (stop)",
  length: "길이 한도 (length)",
  aborted: "중단 (aborted)",
  error: "오류 (error)",
  "content-filter": "안전 필터 (content-filter)",
};

function finishLabel(reason: string | null): string {
  if (reason === null) return "—";
  return FINISH_LABELS[reason] ?? reason;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
}
