import type { ExtractResult } from "./extract-schema";
import { nameKey, similarity } from "./trigram";

/**
 * 추출 결과 → 적용 계획 (명세서 §6.2 "적용 단계" 2~5). DB 없이 도는 순수 함수다.
 * 실제 쓰기는 `apply.ts`가 트랜잭션 안에서 **그 순간의 상태를 다시 읽어** 이 함수를 부른 뒤 한다.
 *
 * 하는 일
 * - 없는 참조(id·tempId) 버리기(환각 방지), 근거 seq를 이번 대상 메시지로 거르기
 * - 새 노드: 이름·별칭이 같거나(대소문자·공백 무시) trigram 유사도 0.8 이상인 노드가 있으면 그 노드로 잇기
 * - 잠긴 항목(사용자가 고친 것)을 고치거나 대체·무효화하려 하면 버린다. 제안은 남기지 않는다(C1 검수 결정 —
 *   이상하면 사용자가 표에서 직접 고친다)
 * - 관계: 같은 방향 관계가 이미 있으면 새 행을 만들고 옛 행을 대체(superseded) — 되감기로 되살릴 수 있게.
 *   호감도는 한 번에 ±20까지(관계 이름 자체가 바뀐 대체는 예외), "나 → 캐릭터"는 숫자 없이(묶음 A 결정)
 * - 같은 내용의 기억은 만들지 않기(NOOP), 길이·범위 맞추기
 * - 노드 설명·속성 = 신원 카드(묶음 C2 결정): 비어 있는 설명·없는 속성만 채운다(있는 값은 고치지 않는다 —
 *   바뀐 점은 기억으로), 캐릭터·나 노드는 설명·속성을 쓰지 않는다(정체성은 캐릭터 설정·페르소나). 별칭은 더한다
 * - 기억의 검색 단서(cues, M2-17): 짧게 자르고 4개까지
 */

export const NODE_MATCH_SIMILARITY = 0.8;
export const MEMORY_DUPLICATE_SIMILARITY = 0.9;
/** 한 번의 추출에서 호감도가 바뀔 수 있는 폭(묶음 A 결정). 관계 자체가 바뀐 대체는 예외 */
export const AFFINITY_STEP_LIMIT = 20;
/** 한 번의 추출에서 적용할 연산 수 상한(명세 `ops.max(25)`) */
export const MAX_ACTIONS = 25;
/** 잠긴 항목을 바꾸려 한 연산을 버린 이유(로그) */
const LOCKED = "잠긴 항목 — 사용자가 고친 값 유지";

const LIMITS = {
  name: 40,
  alias: 40,
  aliases: 5,
  summary: 200,
  attrKey: 30,
  attrValue: 100,
  relation: 30,
  description: 150,
  content: 200,
  storyTime: 40,
  reason: 200,
  cue: 20,
  cues: 4,
} as const;

const PERSON_KINDS = new Set(["character", "user", "npc"]);

export type NodeState = {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  summary: string;
  attributes: Record<string, string>;
  locked: boolean;
};
export type EdgeState = {
  id: string;
  src: string;
  dst: string;
  relation: string;
  description: string;
  affinity: number | null;
  locked: boolean;
};
export type MemoryState = { id: string; content: string; locked: boolean };

/** 계획을 세울 때의 방 상태(활성 항목만)와 프롬프트에서 쓴 짧은 참조 */
export type PlanState = {
  nodes: NodeState[];
  edges: EdgeState[];
  memories: MemoryState[];
  /** 프롬프트의 짧은 참조 → 실제 id. 예: { N1: "uuid…" } */
  refs: Record<string, string>;
  /** 이번 대상 메시지의 seq(근거로 받을 수 있는 값) */
  targetSeqs: number[];
  /** 아는 사람을 비워 둔 기억의 기본값: 장면에 있던 캐릭터 + 사용자 노드 id */
  defaultKnowerIds: string[];
};

export type NodeKey = { id: string } | { temp: string };

export type PlanAction =
  | {
      type: "create_node";
      temp: string;
      kind: string;
      name: string;
      aliases: string[];
      summary: string;
      sourceSeqs: number[];
    }
  | {
      type: "update_node";
      id: string;
      summary: string | null;
      attributes: Record<string, string>;
      addAliases: string[];
      sourceSeqs: number[];
    }
  | {
      type: "create_edge";
      src: NodeKey;
      dst: NodeKey;
      relation: string;
      description: string;
      affinity: number | null;
      /** 대체할 옛 관계 id(같은 방향 관계 갱신 또는 관계 변화) */
      supersedes: string | null;
      sourceSeqs: number[];
    }
  | {
      type: "create_memory";
      content: string;
      kind: string;
      importance: number;
      knowledge: "everyone" | "scoped";
      subjects: NodeKey[];
      knowers: NodeKey[];
      storyTime: string | null;
      /** 검색 단서(M2-17) */
      cues: string[];
      supersedes: string | null;
      sourceSeqs: number[];
    }
  | { type: "invalidate"; table: "memories" | "mem_edges"; id: string; reason: string };

export type Dropped = { what: string; reason: string };
export type ExtractPlan = { actions: PlanAction[]; dropped: Dropped[] };

function clip(text: string | null | undefined, max: number): string {
  const s = (text ?? "").replace(/\s+/g, " ").trim();
  const chars = [...s];
  return chars.length > max ? `${chars.slice(0, max - 1).join("")}…` : s;
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function planExtraction(result: ExtractResult, state: PlanState): ExtractPlan {
  const actions: PlanAction[] = [];
  const dropped: Dropped[] = [];
  const drop = (what: string, reason: string) => dropped.push({ what, reason });

  const nodeById = new Map(state.nodes.map((n) => [n.id, n]));
  const edgeById = new Map(state.edges.map((e) => [e.id, e]));
  const memoryById = new Map(state.memories.map((m) => [m.id, m]));
  const targetSeqs = new Set(state.targetSeqs);
  const fallbackSeq = state.targetSeqs.length ? Math.max(...state.targetSeqs) : 0;

  /** 근거 seq: 이번 대상 메시지에 있는 것만. 비면 대상의 마지막 seq(되감기 무효화가 보수적으로 걸리게) */
  const seqsOf = (raw: number[]): number[] => {
    const ok = [...new Set(raw.map((n) => Math.round(n)).filter((n) => targetSeqs.has(n)))];
    return ok.length ? ok.sort((a, b) => a - b) : fallbackSeq ? [fallbackSeq] : [];
  };

  // ── 노드: 새 노드는 기존 노드(또는 앞서 만든 새 노드)와 이름이 겹치면 그쪽으로 잇는다 ──
  const temps = new Map<string, { key: NodeKey; kind: string; name: string; aliases: string[] }>();

  const matchNode = (name: string, aliases: string[]): NodeKey | null => {
    const names = [name, ...aliases].filter(Boolean);
    for (const n of state.nodes) {
      const theirs = [n.name, ...n.aliases];
      for (const a of names)
        for (const b of theirs)
          if (nameKey(a) === nameKey(b) || similarity(a, b) >= NODE_MATCH_SIMILARITY)
            return { id: n.id };
    }
    for (const t of temps.values()) {
      if (!("temp" in t.key)) continue;
      for (const a of names)
        for (const b of [t.name, ...t.aliases])
          if (nameKey(a) === nameKey(b) || similarity(a, b) >= NODE_MATCH_SIMILARITY) return t.key;
    }
    return null;
  };

  for (const raw of result.newNodes) {
    const name = clip(raw.name, LIMITS.name);
    const tempId = raw.tempId.trim();
    if (!name || !tempId) {
      drop(`새 노드 ${raw.tempId}`, "이름·tempId 없음");
      continue;
    }
    const aliases = [...new Set(raw.aliases.map((a) => clip(a, LIMITS.alias)).filter(Boolean))]
      .filter((a) => nameKey(a) !== nameKey(name))
      .slice(0, LIMITS.aliases);
    const existing = matchNode(name, aliases);
    if (existing) {
      temps.set(tempId, { key: existing, kind: raw.kind, name, aliases });
      drop(`새 노드 ${name}`, "같은 노드가 있어 그 노드로 이음");
      continue;
    }
    temps.set(tempId, { key: { temp: tempId }, kind: raw.kind, name, aliases });
    actions.push({
      type: "create_node",
      temp: tempId,
      kind: raw.kind,
      name,
      aliases,
      summary: clip(raw.summary, LIMITS.summary),
      sourceSeqs: seqsOf(raw.sourceSeqs),
    });
  }

  /** 참조 → 노드 키. 짧은 참조(N…), 같은 응답의 tempId, 그래도 없으면 이름으로 찾는다. 없으면 null(버림) */
  const resolveNode = (ref: string): NodeKey | null => {
    const r = ref.trim();
    const id = state.refs[r];
    if (id && nodeById.has(id)) return { id };
    const t = temps.get(r);
    if (t) return t.key;
    const byName = state.nodes.find((n) =>
      [n.name, ...n.aliases].some((x) => nameKey(x) === nameKey(r)),
    );
    return byName ? { id: byName.id } : null;
  };
  const kindOf = (key: NodeKey): string => {
    if ("id" in key) return nodeById.get(key.id)?.kind ?? "npc";
    return temps.get(key.temp)?.kind ?? "npc";
  };
  const keyString = (key: NodeKey) => ("id" in key ? key.id : `temp:${key.temp}`);

  // ── 노드 갱신 ──
  for (const raw of result.nodeUpdates) {
    const id = state.refs[raw.id.trim()];
    const node = id ? nodeById.get(id) : undefined;
    if (!node) {
      drop(`노드 갱신 ${raw.id}`, "없는 노드");
      continue;
    }
    // 캐릭터·나는 설명·속성을 쓰지 않고(별칭만), 다른 노드는 빈 칸만 채운다(묶음 C2)
    const identityFixed = node.kind === "character" || node.kind === "user";
    let summary = raw.summary == null ? null : clip(raw.summary, LIMITS.summary);
    const attributes: Record<string, string> = {};
    for (const { key, value } of raw.attributes) {
      const k = clip(key, LIMITS.attrKey);
      const v = clip(value, LIMITS.attrValue);
      if (k && v && node.attributes[k] !== v) attributes[k] = v;
    }
    const wanted = (summary && summary !== node.summary) || Object.keys(attributes).length > 0;
    if (identityFixed) {
      summary = null;
      for (const k of Object.keys(attributes)) delete attributes[k];
    } else {
      if (node.summary.trim()) summary = null;
      for (const k of Object.keys(attributes))
        if ((node.attributes[k] ?? "").trim()) delete attributes[k];
    }
    const refused =
      wanted && summary === null && !Object.keys(attributes).length
        ? identityFixed
          ? "캐릭터·나의 설명·속성은 AI가 쓰지 않음"
          : "있는 설명·속성은 고치지 않음"
        : null;
    const have = new Set([node.name, ...node.aliases].map(nameKey));
    const addAliases = [
      ...new Set(raw.addAliases.map((a) => clip(a, LIMITS.alias)).filter(Boolean)),
    ]
      .filter((a) => !have.has(nameKey(a)))
      .slice(0, LIMITS.aliases);
    const summaryChanged = summary !== null && summary !== "" && summary !== node.summary;
    if (!summaryChanged && !Object.keys(attributes).length && !addAliases.length) {
      drop(`노드 갱신 ${node.name}`, refused ?? "바뀐 것 없음");
      continue;
    }
    if (refused) drop(`노드 갱신 ${node.name}`, `${refused} — 별칭만 더함`);
    if (node.locked) {
      drop(`노드 갱신 ${node.name}`, LOCKED);
      continue;
    }
    actions.push({
      type: "update_node",
      id: node.id,
      summary: summaryChanged ? summary : null,
      attributes,
      addAliases,
      sourceSeqs: seqsOf(raw.sourceSeqs),
    });
  }

  // ── 관계: 같은 방향은 마지막 것 하나만 ──
  const relationByPair = new Map<string, ExtractResult["relations"][number]>();
  const pairKeys = new Map<string, { src: NodeKey; dst: NodeKey }>();
  for (const raw of result.relations) {
    const src = resolveNode(raw.src);
    const dst = resolveNode(raw.dst);
    if (!src || !dst) {
      drop(`관계 ${raw.src}→${raw.dst}`, "없는 노드");
      continue;
    }
    if (keyString(src) === keyString(dst)) {
      drop(`관계 ${raw.src}→${raw.dst}`, "자기 자신");
      continue;
    }
    const pair = `${keyString(src)}>${keyString(dst)}`;
    if (relationByPair.has(pair))
      drop(`관계 ${raw.src}→${raw.dst}`, "같은 방향 관계가 여러 개 — 마지막 것만");
    relationByPair.set(pair, raw);
    pairKeys.set(pair, { src, dst });
  }
  for (const [pair, raw] of relationByPair) {
    const { src, dst } = pairKeys.get(pair)!;
    const relation = clip(raw.relation, LIMITS.relation);
    if (!relation) {
      drop(`관계 ${raw.src}→${raw.dst}`, "관계 이름 없음");
      continue;
    }
    const description = clip(raw.description, LIMITS.description);
    // "나 → 캐릭터"는 호감도 숫자를 두지 않는다
    let affinity =
      kindOf(src) === "user" || raw.affinity == null
        ? null
        : clamp(Math.round(raw.affinity), -100, 100);

    const current =
      "id" in src && "id" in dst
        ? state.edges.find((e) => e.src === src.id && e.dst === dst.id)
        : undefined;
    const replaced = raw.replacesEdgeId
      ? edgeById.get(state.refs[raw.replacesEdgeId.trim()] ?? "")
      : undefined;
    if (raw.replacesEdgeId && !replaced)
      drop(`관계 대체 ${raw.replacesEdgeId}`, "없는 관계 — 대체 없이 처리");
    const old = replaced ?? current;

    // 관계 이름이 그대로면 대체라도 "갱신"으로 보고 호감도 폭을 막는다
    const relationChanged = !!replaced && nameKey(replaced.relation) !== nameKey(relation);
    if (old && affinity !== null && old.affinity !== null && !relationChanged) {
      affinity = clamp(
        affinity,
        old.affinity - AFFINITY_STEP_LIMIT,
        old.affinity + AFFINITY_STEP_LIMIT,
      );
    }
    if (
      old &&
      old.relation === relation &&
      old.description === description &&
      old.affinity === affinity
    ) {
      drop(`관계 ${raw.src}→${raw.dst}`, "기존 관계와 같음");
      continue;
    }
    if (old?.locked) {
      drop(`관계 ${raw.src}→${raw.dst}`, LOCKED);
      continue;
    }
    actions.push({
      type: "create_edge",
      src,
      dst,
      relation,
      description,
      affinity,
      supersedes: old?.id ?? null,
      sourceSeqs: seqsOf(raw.sourceSeqs),
    });
    // 같은 계획 안에서 두 번 대체하지 않게(대체 대상이 다른 쌍이면 그 쌍의 현재 관계도 함께 대체)
    if (replaced && current && current.id !== replaced.id && !current.locked) {
      actions.push({
        type: "invalidate",
        table: "mem_edges",
        id: current.id,
        reason: "관계가 바뀌어 대체됨",
      });
    }
  }

  // ── 기억 ──
  const seenContent = state.memories.map((m) => m.content);
  for (const raw of result.memories) {
    const content = clip(raw.content, LIMITS.content);
    if (!content) {
      drop("기억", "내용 없음");
      continue;
    }
    if (
      seenContent.some(
        (c) =>
          nameKey(c) === nameKey(content) || similarity(c, content) >= MEMORY_DUPLICATE_SIMILARITY,
      )
    ) {
      drop(`기억 "${content}"`, "같은 기억이 있음");
      continue;
    }
    const subjects = dedupeKeys(raw.subjects.map(resolveNode).filter((k): k is NodeKey => !!k));
    if (!subjects.length) {
      drop(`기억 "${content}"`, "주제 노드 없음");
      continue;
    }
    let knowledge: "everyone" | "scoped" = "scoped";
    let knowers: NodeKey[] = [];
    if (raw.knowers === null) knowledge = "everyone";
    else {
      knowers = dedupeKeys(
        raw.knowers
          .map(resolveNode)
          .filter((k): k is NodeKey => !!k && PERSON_KINDS.has(kindOf(k))),
      );
      if (!knowers.length) knowers = state.defaultKnowerIds.map((id) => ({ id }));
    }
    const replaced = raw.replacesMemoryId
      ? memoryById.get(state.refs[raw.replacesMemoryId.trim()] ?? "")
      : undefined;
    if (raw.replacesMemoryId && !replaced)
      drop(`기억 대체 ${raw.replacesMemoryId}`, "없는 기억 — 새 기억으로 처리");
    const importance = clamp(Math.round(raw.importance || 3), 1, 5);
    const sourceSeqs = seqsOf(raw.sourceSeqs);
    if (replaced?.locked) {
      drop(`기억 대체 ${raw.replacesMemoryId}`, LOCKED);
      continue;
    }
    seenContent.push(content);
    actions.push({
      type: "create_memory",
      content,
      kind: raw.kind,
      importance,
      knowledge,
      subjects,
      knowers,
      storyTime: raw.storyTime ? clip(raw.storyTime, LIMITS.storyTime) || null : null,
      cues: cleanCues(raw.cues ?? []),
      supersedes: replaced?.id ?? null,
      sourceSeqs,
    });
  }

  // ── 무효화 ──
  const invalidated = new Set<string>();
  for (const raw of result.invalidations) {
    const id = state.refs[raw.target.trim()];
    const memory = id ? memoryById.get(id) : undefined;
    const edge = id ? edgeById.get(id) : undefined;
    const target = memory ?? edge;
    if (!id || !target || invalidated.has(id)) {
      drop(`무효화 ${raw.target}`, "없는 항목");
      continue;
    }
    invalidated.add(id);
    const table = memory ? "memories" : "mem_edges";
    const reason = clip(raw.reason, LIMITS.reason);
    if (target.locked) {
      drop(`무효화 ${raw.target}`, LOCKED);
      continue;
    }
    actions.push({ type: "invalidate", table, id, reason });
  }

  // 대체 대상이 같은 응답에서 무효화되기도 하면 무효화를 뺀다(대체가 우선)
  const superseded = new Set(
    actions.flatMap((a) =>
      (a.type === "create_edge" || a.type === "create_memory") && a.supersedes
        ? [a.supersedes]
        : [],
    ),
  );
  const final = actions.filter((a) => !(a.type === "invalidate" && superseded.has(a.id)));

  if (final.length > MAX_ACTIONS) {
    for (const a of final.slice(MAX_ACTIONS)) drop(a.type, `한 번에 ${MAX_ACTIONS}개까지`);
  }
  return { actions: keepNodesNeeded(final.slice(0, MAX_ACTIONS)), dropped };
}

/** 단서: 공백 정리·자르기, 같은 것(공백·대소문자 무시) 빼고 4개까지 */
export function cleanCues(raw: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const c of raw) {
    const cue = clip(c, LIMITS.cue);
    const key = nameKey(cue);
    if (!cue || seen.has(key)) continue;
    seen.add(key);
    out.push(cue);
    if (out.length >= LIMITS.cues) break;
  }
  return out;
}

function dedupeKeys(keys: NodeKey[]): NodeKey[] {
  const seen = new Set<string>();
  return keys.filter((k) => {
    const s = "id" in k ? k.id : `temp:${k.temp}`;
    if (seen.has(s)) return false;
    seen.add(s);
    return true;
  });
}

/**
 * 상한으로 잘린 뒤 남은 관계·기억이 잘려 나간 새 노드를 가리키면 그 관계·기억도 뺀다.
 * (새 노드는 앞에 있어 잘 잘리지 않지만, 순서가 바뀌어도 깨진 참조가 DB에 가지 않게)
 */
function keepNodesNeeded(actions: PlanAction[]): PlanAction[] {
  const temps = new Set(actions.flatMap((a) => (a.type === "create_node" ? [a.temp] : [])));
  const ok = (k: NodeKey) => "id" in k || temps.has(k.temp);
  return actions.filter((a) => {
    if (a.type === "create_edge") return ok(a.src) && ok(a.dst);
    if (a.type === "create_memory") return a.subjects.every(ok) && a.knowers.every(ok);
    return true;
  });
}
