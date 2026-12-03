/**
 * "기억 보기(간단)"(M2 묶음 A) 화면 데이터. DB 함수 `room_memory_view`(security invoker, RLS)가 돌려주는 JSON 모양.
 * 묶음 C에서 정렬·필터·편집이 되는 표(M2-6)로 바뀐다.
 */

export type MemoryViewNode = {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  summary: string | null;
  attributes: Record<string, string>;
  origin: string;
  locked: boolean;
  sourceSeqs: number[];
};
export type MemoryViewEdge = {
  id: string;
  src: string;
  dst: string;
  srcName: string;
  dstName: string;
  relation: string;
  description: string | null;
  affinity: number | null;
  origin: string;
  locked: boolean;
  status: string;
  sourceSeqs: number[];
};
export type MemoryViewMemory = {
  id: string;
  content: string;
  kind: string;
  importance: number;
  knowledge: "everyone" | "scoped";
  storyTime: string | null;
  origin: string;
  locked: boolean;
  status: "active" | "superseded" | "invalidated";
  sourceSeqs: number[];
  subjects: string[];
  knowers: string[];
};
export type MemoryView = {
  extractedUptoSeq: number;
  lastSeq: number | null;
  /** 확정된 마지막 메시지(마지막 사용자 메시지). 추출은 여기까지만 */
  confirmedSeq: number | null;
  /** 줄거리 요약(M2-4). 잠기면(사용자가 고침) AI 요약은 summaryProposal에만 */
  summary: string;
  summaryLocked: boolean;
  summaryProposal: string | null;
  summaryUptoSeq: number;
  nodes: MemoryViewNode[];
  edges: MemoryViewEdge[];
  memories: MemoryViewMemory[];
  proposals: number;
  lastJob: {
    status: "queued" | "running" | "done" | "failed" | "canceled";
    fromSeq: number;
    toSeq: number;
    attempts: number;
    error: string | null;
    createdAt: string;
  } | null;
  lastSummaryJob?: MemoryView["lastJob"];
};

export const NODE_KIND_LABEL: Record<string, string> = {
  character: "캐릭터",
  user: "나",
  npc: "인물",
  place: "장소",
  item: "물건",
  event: "사건",
  group: "집단",
  concept: "개념",
};

export const MEMORY_KIND_LABEL: Record<string, string> = {
  fact: "사실",
  event: "사건",
  promise: "약속",
  secret: "비밀",
  preference: "취향",
  status: "상태",
};

export const MEMORY_STATUS_LABEL: Record<string, string> = {
  active: "유효",
  superseded: "대체됨",
  invalidated: "무효",
};

export const ORIGIN_LABEL: Record<string, string> = {
  canon: "원작",
  auto: "자동",
  user: "직접",
};

/** 호감도 표시: +60 / -20 / 0 */
export function formatAffinity(n: number | null): string | null {
  if (n === null) return null;
  return n > 0 ? `+${n}` : `${n}`;
}

/** 다음 추출까지 남은 확정 메시지 수(6메시지마다). 마지막 답은 다음 말을 보내야 확정 */
export function messagesUntilNextExtract(view: MemoryView, every = 6): number {
  const pending = Math.max(0, (view.confirmedSeq ?? 0) - view.extractedUptoSeq);
  return Math.max(0, every - pending);
}

/** 다음 줄거리 요약까지 남은 확정 메시지 수(20메시지마다, M2-4) */
export function messagesUntilNextSummary(view: MemoryView, every = 20): number {
  const pending = Math.max(0, (view.confirmedSeq ?? 0) - (view.summaryUptoSeq ?? 0));
  return Math.max(0, every - pending);
}

export function jobStatusText(job: MemoryView["lastJob"]): string | null {
  if (!job) return null;
  const range = `${job.fromSeq}~${job.toSeq}번 메시지`;
  switch (job.status) {
    case "queued":
      return `${range} 정리 대기 중`;
    case "running":
      return `${range} 정리 중…`;
    case "done":
      return `${range}까지 정리함`;
    case "failed":
      return `${range} 정리 실패(${job.attempts}회 시도)`;
    case "canceled":
      return `${range} 정리 취소(되감기·다시 생성)`;
  }
}
