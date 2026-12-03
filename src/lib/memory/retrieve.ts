import { estimateTokens } from "@/lib/llm/tokens";

import { similarity } from "./trigram";

/**
 * 기억 검색과 기억 블록 (명세서 §6.3·6.4, M2-5). 순수 함수 — DB·LLM 없이 테스트한다.
 *
 * 재료는 DB 함수 `room_memory_for_prompt`(화자가 아는 활성 기억만, 활성 인물·관계 전부, 줄거리)가 한 번에 준다.
 * 여기서는 점수를 매겨 예산(`MEMORY_TOKEN_BUDGET`, 기본 1,200토큰) 안에서 고르고, 프롬프트에 넣을 글로 바꾼다.
 *
 *  ① 필수: 화자에 걸린 관계(화자→X, X→화자), 사용자↔다른 등장 캐릭터 관계, 고정(pinned) 기억
 *  ② 후보: 화자가 아는 나머지 활성 기억
 *  ③ 점수 = 0.40·중요도/5 + 0.35·언급 + 0.15·최근성 + 0.10·글 유사도 (+ 열린 미해결 일 0.10, 묶음 C2)
 *     언급 = 주제 노드 이름이 최근 대화에 나옴(1) 또는 검색 단서가 최근 3개 메시지에 나옴(1개 0.75, 2개 이상 1, M2-17)
 *  ④ 점수순으로 예산 안에서 담는다(들어가지 않는 것은 건너뛰고 더 짧은 것을 계속 본다)
 *  ⑤ 최근 대화에 이름이 나온 인물·장소의 요약·속성을 예산 안에서 더한다
 * 필수 항목도 예산을 넘으면 넣지 않는다(인수 조건: 기억 블록이 예산을 넘지 않음).
 */

export const DEFAULT_MEMORY_BUDGET = 1200;
/** 언급을 볼 최근 메시지 수(명세 §6.3의 K) */
export const MENTION_WINDOW = 8;
export const SCORE_WEIGHTS = {
  importance: 0.4,
  mention: 0.35,
  recency: 0.15,
  textSim: 0.1,
} as const;
/** 최근성 반감 척도(seq). exp(-(현재 seq − 근거 seq) / 200) */
export const RECENCY_SCALE = 200;
/** 검색 단서를 볼 최근 메시지 수(M2-17). 이름보다 좁게 — 지금 화제에서 나온 낱말만 */
export const CUE_WINDOW = 3;
/** 단서가 1개 맞으면 언급 0.75, 2개 이상이면 1 */
export const CUE_SCORE = [0, 0.75, 1] as const;
/** 미해결 일(thread)에 더하는 점수(묶음 C2) — 풀리지 않은 일은 이야기가 다시 돌아갈 곳이라 조금 앞에 둔다 */
export const THREAD_BONUS = 0.1;

export type SourceNode = {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  summary: string | null;
  attributes: Record<string, unknown> | null;
};
export type SourceEdge = {
  id: string;
  src: string;
  dst: string;
  relation: string;
  description: string | null;
  affinity: number | null;
};
export type SourceMemory = {
  id: string;
  content: string;
  kind: string;
  importance: number;
  pinned: boolean;
  storyTime: string | null;
  sourceSeqs: number[];
  subjects: string[];
  /** 검색 단서(M2-17). 원작·사용자 기억이나 C2 전 기억은 비어 있다 */
  cues: string[];
};
/** `room_memory_for_prompt`의 결과 */
export type MemorySource = {
  summary: string;
  speakerNodeId: string | null;
  userNodeId: string | null;
  nodes: SourceNode[];
  edges: SourceEdge[];
  memories: SourceMemory[];
};

export type RetrieveInput = {
  source: MemorySource;
  /** 최근 메시지(방금 보낸 사용자 메시지 포함) 글. 언급 판정에 쓴다 */
  recentTexts: string[];
  /** 이번 사용자 입력(다시 생성이면 마지막 사용자 메시지). 글 유사도에 쓴다 */
  userInput: string;
  /** 지금 seq(최근성 기준) */
  currentSeq: number;
  budget?: number;
};

export type ScoredMemory = SourceMemory & {
  score: number;
  required: boolean;
  /** 언급 점수를 단서가 올렸을 때 맞은 단서(이름 언급만으로 같거나 높으면 빈 배열) */
  cueHits: string[];
};

export type Retrieval = {
  edges: SourceEdge[];
  memories: ScoredMemory[];
  nodes: SourceNode[];
  /** 기억 블록 근사 토큰(줄거리 제외) */
  tokens: number;
  budget: number;
};

export const EMPTY_RETRIEVAL: Retrieval = {
  edges: [],
  memories: [],
  nodes: [],
  tokens: 0,
  budget: 0,
};

const KIND_LABEL: Record<string, string> = {
  fact: "사실",
  event: "사건",
  promise: "약속",
  secret: "비밀",
  preference: "취향",
  status: "상태",
  thread: "미해결 일",
};

function compact(text: string): string {
  return text.replace(/\s+/g, "").toLowerCase();
}

/** 글에 나온 단서(공백 무시, 2글자 이상). 한 글자 단서는 오탐이 많아 보지 않는다 */
export function cueHits(cues: string[], haystack: string): string[] {
  return cues.filter((c) => {
    const key = compact(c);
    return key.length >= 2 && haystack.includes(key);
  });
}

/** 이름·별칭이 글에 나오는가. 한 글자 이름은 오탐이 많아 보지 않는다 */
function mentioned(node: SourceNode, haystack: string): boolean {
  return [node.name, ...node.aliases].some((n) => {
    const key = compact(n);
    return key.length >= 2 && haystack.includes(key);
  });
}

type Names = { nameOf: (id: string) => string; userNodeId: string | null };

function signed(n: number): string {
  return n > 0 ? `+${n}` : String(n);
}

function edgeLine(e: SourceEdge, names: Names): string {
  const who = (id: string) => `${names.nameOf(id)}${id === names.userNodeId ? "(사용자)" : ""}`;
  const head = `${who(e.src)} → ${who(e.dst)}: ${e.relation}`;
  const aff = e.affinity === null ? "" : `, 호감 ${signed(e.affinity)}`;
  const desc = e.description?.trim() ? ` · ${e.description.trim()}` : "";
  return `${head}${aff}${desc}`;
}

function memoryLine(m: SourceMemory): string {
  const when = m.storyTime?.trim() ? ` (${m.storyTime.trim()})` : "";
  return `[${KIND_LABEL[m.kind] ?? "사실"}·${m.importance}] ${m.content.trim()}${when}`;
}

function attributesText(attrs: Record<string, unknown> | null): string {
  if (!attrs) return "";
  return Object.entries(attrs)
    .filter(([, v]) => v !== null && v !== undefined && String(v).trim() !== "")
    .map(([k, v]) => `${k} ${String(v).trim()}`)
    .join(", ");
}

function nodeLine(n: SourceNode): string {
  const parts = [n.summary?.trim(), attributesText(n.attributes)].filter(Boolean);
  return `${n.name}: ${parts.join(" / ")}`;
}

/** YAML 목록 한 줄의 토큰(들여쓰기·기호 포함). 고를 때 예산 계산에 쓴다 */
function lineCost(line: string): number {
  return estimateTokens(`  - ${line}\n`);
}

/** 블록 머리·구역 이름 몫. 실제로 넣을 때만 더한다 */
const HEADER_COST = 30;
const SECTION_COST = 4;

export function retrieveMemories(input: RetrieveInput): Retrieval {
  const { source } = input;
  const budget = input.budget ?? DEFAULT_MEMORY_BUDGET;
  const speaker = source.speakerNodeId;
  const user = source.userNodeId;
  const byId = new Map(source.nodes.map((n) => [n.id, n]));
  const names: Names = { nameOf: (id) => byId.get(id)?.name ?? "?", userNodeId: user };
  const haystack = compact(input.recentTexts.slice(-MENTION_WINDOW).join("\n"));
  const cueHaystack = compact(input.recentTexts.slice(-CUE_WINDOW).join("\n"));

  // 늘 장면에 있는 화자·사용자를 뺀, 최근 대화에 이름이 나온 노드
  const mentionedIds = new Set(
    source.nodes
      .filter((n) => n.id !== speaker && n.id !== user && mentioned(n, haystack))
      .map((n) => n.id),
  );

  let used = 0;
  const fits = (cost: number, newSection: boolean) => {
    const extra = (used === 0 ? HEADER_COST : 0) + (newSection ? SECTION_COST : 0);
    return used + extra + cost <= budget;
  };
  const take = (cost: number, newSection: boolean) => {
    used += (used === 0 ? HEADER_COST : 0) + (newSection ? SECTION_COST : 0) + cost;
  };

  // ① 관계: 화자에 걸린 것, 사용자↔다른 등장 캐릭터. 화자↔사용자를 먼저, 그다음 호감 크기순
  const isCharacter = (id: string) => byId.get(id)?.kind === "character";
  const requiredEdges = source.edges
    .filter(
      (e) =>
        (speaker !== null && (e.src === speaker || e.dst === speaker)) ||
        (user !== null &&
          (e.src === user || e.dst === user) &&
          isCharacter(e.src === user ? e.dst : e.src)),
    )
    .sort((a, b) => {
      const ua = Number(a.src === user || a.dst === user);
      const ub = Number(b.src === user || b.dst === user);
      if (ua !== ub) return ub - ua;
      const sa = Number(a.src === speaker);
      const sb = Number(b.src === speaker);
      if (sa !== sb) return sb - sa;
      return Math.abs(b.affinity ?? 0) - Math.abs(a.affinity ?? 0);
    });
  const edges: SourceEdge[] = [];
  for (const e of requiredEdges) {
    const cost = lineCost(edgeLine(e, names));
    if (!fits(cost, edges.length === 0)) continue;
    take(cost, edges.length === 0);
    edges.push(e);
  }

  // ② ③ 기억: 고정 먼저, 나머지는 점수순
  const userText = input.userInput.trim();
  const scored: ScoredMemory[] = source.memories.map((m) => {
    const subjects = m.subjects.map((id) => byId.get(id)).filter((n): n is SourceNode => !!n);
    const others = subjects.filter((n) => n.id !== speaker && n.id !== user);
    // 화자·사용자는 늘 장면에 있어 이름이 늘 나온다 → 그들만의 기억은 0.5, 다른 주제가 언급되면 1
    const nameMention = others.some((n) => mentionedIds.has(n.id))
      ? 1
      : others.length === 0 && subjects.length > 0
        ? 0.5
        : 0;
    const hits = cueHits(m.cues, cueHaystack);
    const cueMention = CUE_SCORE[Math.min(hits.length, 2)];
    const mention = Math.max(nameMention, cueMention);
    const last = m.sourceSeqs.length ? Math.max(...m.sourceSeqs) : null;
    const recency =
      last === null ? 0 : Math.exp(-Math.max(0, input.currentSeq - last) / RECENCY_SCALE);
    const textSim = userText ? similarity(userText, m.content) : 0;
    const score =
      SCORE_WEIGHTS.importance * (m.importance / 5) +
      SCORE_WEIGHTS.mention * mention +
      SCORE_WEIGHTS.recency * recency +
      SCORE_WEIGHTS.textSim * textSim +
      (m.kind === "thread" ? THREAD_BONUS : 0);
    return {
      ...m,
      score: Math.round(score * 1000) / 1000,
      required: m.pinned,
      cueHits: cueMention > nameMention ? hits : [],
    };
  });
  scored.sort((a, b) => Number(b.required) - Number(a.required) || b.score - a.score);
  const memories: ScoredMemory[] = [];
  for (const m of scored) {
    const cost = lineCost(memoryLine(m));
    if (!fits(cost, memories.length === 0)) continue;
    take(cost, memories.length === 0);
    memories.push(m);
  }

  // ⑤ 언급된 인물·장소의 요약·속성
  const nodes: SourceNode[] = [];
  for (const n of source.nodes) {
    if (!mentionedIds.has(n.id)) continue;
    if (!n.summary?.trim() && !attributesText(n.attributes)) continue;
    const cost = lineCost(nodeLine(n));
    if (!fits(cost, nodes.length === 0)) continue;
    take(cost, nodes.length === 0);
    nodes.push(n);
  }

  return { edges, memories, nodes, tokens: used, budget };
}

export const MEMORY_FORMATS = ["yaml", "prose"] as const;
export type MemoryFormat = (typeof MEMORY_FORMATS)[number];
/**
 * 실제 채팅이 쓰는 모양. 묶음 B는 YAML로 시작해 검수 때 /compare로 비교 →
 * 문단(prose)이 두 번 모두 이김(캐릭터 4.75 vs YAML 4.25 vs 없음 3.88, 2026-12-03) → prose.
 */
export const CURRENT_MEMORY_FORMAT: MemoryFormat = "prose";

/**
 * 고른 기억 → 프롬프트 글(명세 §6.4). 비었으면 null.
 * - prose: 관계·기억·인물을 문장으로 이어 쓴 문단(채팅 기본, 검수 비교 결과)
 * - yaml: relationships / facts / entities 목록(명세 §6.4 원안, 비교용)
 */
export function formatMemoryBlock(
  r: Retrieval,
  source: Pick<MemorySource, "nodes" | "speakerNodeId" | "userNodeId">,
  speakerName: string,
  format: MemoryFormat = CURRENT_MEMORY_FORMAT,
): string | null {
  if (!r.edges.length && !r.memories.length && !r.nodes.length) return null;
  const byId = new Map(source.nodes.map((n) => [n.id, n]));
  const names: Names = { nameOf: (id) => byId.get(id)?.name ?? "?", userNodeId: source.userNodeId };

  if (format === "prose") {
    const paras: string[] = [`${speakerName}가 알고 있는 것(${speakerName}의 관점):`];
    if (r.edges.length) {
      paras.push(
        r.edges
          .map((e) => {
            const aff = e.affinity === null ? "" : ` 호감도는 ${signed(e.affinity)}.`;
            const desc = e.description?.trim()
              ? ` ${e.description.trim().replace(/[.。]?$/, ".")}`
              : "";
            return `${names.nameOf(e.src)}에게 ${names.nameOf(e.dst)}${e.dst === source.userNodeId ? "(사용자)" : ""}은(는) ${e.relation}이다.${aff}${desc}`;
          })
          .join(" "),
      );
    }
    if (r.memories.length) {
      paras.push(
        r.memories
          .map((m) => {
            const text = m.content.trim().replace(/[.。]?$/, "");
            const notes = [
              m.storyTime?.trim(),
              m.kind === "thread" ? "아직 풀리지 않은 일" : null,
            ].filter(Boolean);
            return `${text}${notes.length ? `(${notes.join(", ")})` : ""}.`;
          })
          .join(" "),
      );
    }
    if (r.nodes.length)
      paras.push(r.nodes.map((n) => `${nodeLine(n).replace(/[.。]?$/, "")}.`).join(" "));
    return paras.join("\n");
  }

  const lines = [`# ${speakerName}가 알고 있는 것 (${speakerName}의 관점)`];
  if (r.edges.length)
    lines.push("relationships:", ...r.edges.map((e) => `  - ${edgeLine(e, names)}`));
  if (r.memories.length) lines.push("facts:", ...r.memories.map((m) => `  - ${memoryLine(m)}`));
  if (r.nodes.length) lines.push("entities:", ...r.nodes.map((n) => `  - ${nodeLine(n)}`));
  return lines.join("\n");
}

/** DB 함수 결과(jsonb) → MemorySource. 모양이 틀리면 빈 재료 */
export function parseMemorySource(raw: unknown): MemorySource {
  const o = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? (v as Record<string, unknown>[]) : []);
  const str = (v: unknown) => (typeof v === "string" ? v : null);
  return {
    summary: str(o.summary) ?? "",
    speakerNodeId: str(o.speakerNodeId),
    userNodeId: str(o.userNodeId),
    nodes: arr(o.nodes).map((n) => ({
      id: String(n.id),
      kind: String(n.kind),
      name: String(n.name),
      aliases: Array.isArray(n.aliases) ? n.aliases.map(String) : [],
      summary: str(n.summary),
      attributes:
        n.attributes && typeof n.attributes === "object"
          ? (n.attributes as Record<string, unknown>)
          : null,
    })),
    edges: arr(o.edges).map((e) => ({
      id: String(e.id),
      src: String(e.src),
      dst: String(e.dst),
      relation: String(e.relation),
      description: str(e.description),
      affinity: typeof e.affinity === "number" ? e.affinity : null,
    })),
    memories: arr(o.memories).map((m) => ({
      id: String(m.id),
      content: String(m.content),
      kind: String(m.kind),
      importance: Number(m.importance) || 3,
      pinned: m.pinned === true,
      storyTime: str(m.storyTime),
      sourceSeqs: Array.isArray(m.sourceSeqs) ? m.sourceSeqs.map(Number) : [],
      subjects: Array.isArray(m.subjects) ? m.subjects.map(String) : [],
      cues: Array.isArray(m.cues) ? m.cues.map(String) : [],
    })),
  };
}

/** 단서로 뽑힌 기억 {기억 id: [단서…]} — generation_logs.injected_memory_cues(M2-17). 없으면 undefined */
export function cueHitsOf(r: Retrieval): Record<string, string[]> | undefined {
  const hits = r.memories.filter((m) => m.cueHits.length > 0);
  return hits.length ? Object.fromEntries(hits.map((m) => [m.id, m.cueHits])) : undefined;
}
