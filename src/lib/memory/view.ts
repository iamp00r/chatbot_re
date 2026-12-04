/**
 * 기억 표(M2 묶음 C1, `/rooms/[id]/memory`) 화면 데이터. DB 함수 `room_memory_view(방, since)`(security invoker, RLS)가
 * 돌려주는 JSON 모양. 묶음 A의 "기억 보기(간단)"에서 시작해 지운·대체된 항목, 노드 id가 더해졌다.
 */

export type ItemStatus = "active" | "superseded" | "invalidated";

export type MemoryViewNode = {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  summary: string | null;
  attributes: Record<string, string>;
  origin: string;
  locked: boolean;
  status: "active" | "invalidated";
  sourceSeqs: number[];
  /** 잠긴·직접 만든 항목인데 근거 메시지가 모두 사라짐(되감기·삭제, 명세 §6.5 4단계) */
  sourceGone: boolean;
  /** 그래프에서 끌어 옮긴 위치(M2-9). 없으면 자동 배치 */
  layout?: { x: number; y: number } | null;
  updatedAt: string;
};
export type MemoryViewEdge = {
  id: string;
  src: string;
  dst: string;
  srcName: string;
  dstName: string;
  srcKind: string;
  relation: string;
  description: string | null;
  affinity: number | null;
  origin: string;
  locked: boolean;
  status: ItemStatus;
  sourceSeqs: number[];
  sourceGone: boolean;
  /** 관계가 바뀌어 이 관계를 대체한 새 관계(그래프 패널의 변화 이력, 묶음 D) */
  supersededBy?: string | null;
  /** 이야기 속 유효 구간(메시지 번호). 대체되면 끝이 새 관계의 시작 */
  validFromSeq?: number | null;
  validToSeq?: number | null;
  updatedAt: string;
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
  pinned: boolean;
  status: ItemStatus;
  sourceSeqs: number[];
  sourceGone: boolean;
  /** 노드 id */
  subjects: string[];
  /** 노드 id(knowledge가 scoped일 때) */
  knowers: string[];
  updatedAt: string;
};
export type MemoryJob = {
  status: "queued" | "running" | "done" | "failed" | "canceled";
  fromSeq: number;
  toSeq: number;
  attempts: number;
  error: string | null;
  createdAt: string;
} | null;
export type MemoryView = {
  extractedUptoSeq: number;
  lastSeq: number | null;
  /** 확정된 마지막 메시지(마지막 사용자 메시지). 추출은 여기까지만 */
  confirmedSeq: number | null;
  /** 줄거리 요약(M2-4). 잠기면(사용자가 고침) AI는 요약하지 않는다 */
  summary: string;
  summaryLocked: boolean;
  summaryUptoSeq: number;
  nodes: MemoryViewNode[];
  edges: MemoryViewEdge[];
  memories: MemoryViewMemory[];
  /** 이 방 memory_ops의 마지막 번호(새 기억 알림의 기준, M2-10) */
  latestOpId: number;
  /** since 뒤에 자동 추출이 만들거나 바꾼 항목 id(알림을 누르고 오면 강조) */
  highlightIds: string[];
  lastJob: MemoryJob;
  lastSummaryJob?: MemoryJob;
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
  thread: "미해결 일",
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

/** 새 기억 알림(M2-10)에 쓰는 자동 추출 기록 한 줄 */
export type MemoryNewsOp = { op: string; table: string; status: string };
export type MemoryNews = { memories: number; edges: number; nodes: number };

/** 자동 추출 기록 → "새 기억 N개 · 관계 M개 변경" 재료. 무효화(되감기)·되살리기는 세지 않는다 */
export function countMemoryNews(ops: MemoryNewsOp[]): MemoryNews {
  const news: MemoryNews = { memories: 0, edges: 0, nodes: 0 };
  for (const o of ops) {
    if (o.status !== "applied") continue;
    else if (o.op === "add_memory" || o.op === "supersede_memory") news.memories++;
    else if (o.op === "add_edge" || o.op === "supersede_edge") news.edges++;
    else if (o.op === "add_node" || o.op === "update_node") news.nodes++;
  }
  return news;
}

/** "새 기억 2개 · 관계 1개 변경 · 인물·장소 1개". 아무것도 없으면 null */
export function memoryNewsText(n: MemoryNews): string | null {
  const parts: string[] = [];
  if (n.memories) parts.push(`새 기억 ${n.memories}개`);
  if (n.edges) parts.push(`관계 ${n.edges}개 변경`);
  if (n.nodes) parts.push(`인물·장소 ${n.nodes}개`);
  return parts.length ? parts.join(" · ") : null;
}
