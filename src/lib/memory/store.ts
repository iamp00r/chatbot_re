import { sql } from "drizzle-orm";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";

import type * as schema from "@/lib/db/schema";

import type { EdgeState, MemoryState, NodeState, PlanAction, PlanState, NodeKey } from "./plan";
import type { ExtractPromptInput } from "./prompts/extract";

/**
 * 기억 파이프라인의 DB 읽기·쓰기 (서버 Drizzle, RLS 우회 — 호출하는 쪽이 방 주인을 확인한 뒤에만 부른다).
 * 테스트(tests/db)가 자기 연결을 넣을 수 있게 db를 인자로 받는다.
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type Db = PostgresJsDatabase<typeof schema> | PostgresJsDatabase<any>;
/** db 또는 트랜잭션 */
export type Exec = Pick<Db, "execute">;

type Row = Record<string, unknown>;
async function rows<T extends Row>(db: Exec, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

// ─────────────────────────── 방 상태 읽기 ───────────────────────────

export type RoomBasics = {
  id: string;
  ownerId: string;
  extractedUptoSeq: number;
  userName: string;
};

export async function loadRoomBasics(db: Exec, roomId: string): Promise<RoomBasics | null> {
  const [r] = await rows<{ id: string; owner_id: string; extracted: number; user_name: string }>(
    db,
    sql`select r.id, r.owner_id, coalesce(r.extracted_upto_seq, 0)::int as extracted,
               coalesce(nullif(btrim(p.name), ''), pr.nickname, '나') as user_name
          from rooms r
          join profiles pr on pr.id = r.owner_id
          left join personas p on p.id = r.persona_id
         where r.id = ${roomId}`,
  );
  if (!r) return null;
  return { id: r.id, ownerId: r.owner_id, extractedUptoSeq: r.extracted, userName: r.user_name };
}

export type ActiveMessage = {
  seq: number;
  role: "user" | "character" | "narrator" | "system";
  content: string;
  speaker: string;
};

/** 활성 경로의 메시지(seq 범위). 화자 이름을 붙인다 */
export async function loadMessages(
  db: Exec,
  roomId: string,
  fromSeq: number,
  toSeq: number,
  userName: string,
): Promise<ActiveMessage[]> {
  const list = await rows<{
    seq: number;
    role: ActiveMessage["role"];
    content: string;
    name: string | null;
  }>(
    db,
    sql`select m.seq::int as seq, m.role, m.content, c.name
          from messages m left join characters c on c.id = m.character_id
         where m.room_id = ${roomId} and m.is_selected and m.deleted_at is null
           and m.seq between ${fromSeq} and ${toSeq}
         order by m.seq`,
  );
  return list.map((m) => ({
    seq: m.seq,
    role: m.role,
    content: m.content,
    speaker:
      m.role === "user" ? userName : m.role === "narrator" ? "내레이션" : (m.name ?? "캐릭터"),
  }));
}

/** 추출 위치 뒤의 활성 메시지 seq들(오름차순) */
/**
 * 아직 추출하지 않은 "확정된" 메시지 seq. 확정 = 마지막 사용자 메시지까지.
 * 그 뒤의 캐릭터 답은 다시 생성·후보 넘기기로 바뀌기 쉬워, 사용자가 다음 말을 보내 고른 뒤에 뽑는다
 * (검수에서: 마지막 답까지 뽑으면 다시 생성할 때마다 그 기억이 무효화됐다).
 */
export async function pendingSeqs(db: Exec, roomId: string, afterSeq: number): Promise<number[]> {
  const list = await rows<{ seq: number }>(
    db,
    sql`select m.seq::int as seq from messages m
         where m.room_id = ${roomId} and m.is_selected and m.deleted_at is null and m.seq > ${afterSeq}
           and m.seq <= (select max(u.seq) from messages u
                          where u.room_id = ${roomId} and u.is_selected and u.deleted_at is null
                            and u.role = 'user')
         order by m.seq`,
  );
  return list.map((m) => m.seq);
}

type FullNode = NodeState & { characterId: string | null; createdAt: string };

export type RoomMemoryState = {
  nodes: FullNode[];
  edges: (EdgeState & { createdAt: string })[];
  memories: (MemoryState & {
    kind: string;
    importance: number;
    subjectIds: string[];
    updatedAt: string;
  })[];
  /** 등장 캐릭터 노드 + 사용자 노드 */
  defaultKnowerIds: string[];
  userNodeId: string | null;
};

/** 방의 활성 노드·관계·기억 전부 */
export async function loadMemoryState(db: Exec, roomId: string): Promise<RoomMemoryState> {
  const [nodes, edges, memories] = await Promise.all([
    rows<{
      id: string;
      kind: string;
      name: string;
      aliases: string[];
      summary: string | null;
      attributes: Record<string, string> | null;
      locked: boolean;
      character_id: string | null;
      created_at: string;
    }>(
      db,
      sql`select id, kind, name, aliases, summary, attributes, locked, character_id, created_at::text
            from mem_nodes where room_id = ${roomId} and status = 'active'
           order by created_at, name, id`,
    ),
    rows<{
      id: string;
      src: string;
      dst: string;
      relation: string;
      description: string | null;
      affinity: number | null;
      locked: boolean;
      created_at: string;
    }>(
      db,
      // 같은 트랜잭션에서 만든 관계는 created_at이 같다 → 이름으로 순서를 고정(프롬프트 참조 E1…가 실행마다 같게)
      sql`select e.id, e.src, e.dst, e.relation, e.description, e.affinity, e.locked, e.created_at::text
            from mem_edges e
            join mem_nodes s on s.id = e.src
            join mem_nodes d on d.id = e.dst
           where e.room_id = ${roomId} and e.status = 'active'
           order by e.created_at, s.name, d.name, e.id`,
    ),
    rows<{
      id: string;
      content: string;
      locked: boolean;
      kind: string;
      importance: number;
      subject_ids: string[] | null;
      updated_at: string;
    }>(
      db,
      sql`select m.id, m.content, m.locked, m.kind, m.importance, m.updated_at::text,
                 array(select s.node_id from memory_subjects s where s.memory_id = m.id) as subject_ids
            from memories m where m.room_id = ${roomId} and m.status = 'active'
           order by m.updated_at desc`,
    ),
  ]);
  const fullNodes: FullNode[] = nodes.map((n) => ({
    id: n.id,
    kind: n.kind,
    name: n.name,
    aliases: n.aliases ?? [],
    summary: n.summary ?? "",
    attributes: n.attributes ?? {},
    locked: n.locked,
    characterId: n.character_id,
    createdAt: n.created_at,
  }));
  const userNode = fullNodes.find((n) => n.kind === "user") ?? null;
  return {
    nodes: fullNodes,
    edges: edges.map((e) => ({
      id: e.id,
      src: e.src,
      dst: e.dst,
      relation: e.relation,
      description: e.description ?? "",
      affinity: e.affinity,
      locked: e.locked,
      createdAt: e.created_at,
    })),
    memories: memories.map((m) => ({
      id: m.id,
      content: m.content,
      locked: m.locked,
      kind: m.kind,
      importance: m.importance,
      subjectIds: m.subject_ids ?? [],
      updatedAt: m.updated_at,
    })),
    defaultKnowerIds: fullNodes
      .filter((n) => (n.kind === "character" && n.characterId) || n.kind === "user")
      .map((n) => n.id),
    userNodeId: userNode?.id ?? null,
  };
}

// ─────────────────────────── 프롬프트 입력 ───────────────────────────

export const PROMPT_NODE_LIMIT = 60;
export const PROMPT_EDGE_LIMIT = 60;
export const PROMPT_MEMORY_LIMIT = 30;

/**
 * 프롬프트에 넣을 노드·관계·기억을 고르고 짧은 참조(N1, E1, M1…)를 붙인다(명세서 §6.2 입력 2~4).
 * - 노드: 등장 캐릭터·사용자 + 대상 메시지에 이름·별칭이 나온 노드 + 최근 것으로 채움(상한)
 * - 관계: 고른 노드끼리의 활성 관계
 * - 기억: 언급된 노드(+등장 캐릭터·사용자)에 관한 활성 기억, 중요도·최근 순 상위 30개
 */
export function selectPromptContext(
  state: RoomMemoryState,
  messages: ActiveMessage[],
  userName: string,
): { input: ExtractPromptInput; refs: Record<string, string> } {
  const text = messages.map((m) => m.content).join("\n");
  const mentioned = new Set(
    state.nodes
      .filter((n) => [n.name, ...n.aliases].some((x) => x.trim().length > 0 && text.includes(x)))
      .map((n) => n.id),
  );
  const core = new Set(state.defaultKnowerIds);
  const ordered = [
    ...state.nodes.filter((n) => core.has(n.id)),
    ...state.nodes.filter((n) => !core.has(n.id) && mentioned.has(n.id)),
    ...[...state.nodes]
      .filter((n) => !core.has(n.id) && !mentioned.has(n.id))
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
  ].slice(0, PROMPT_NODE_LIMIT);
  const included = new Set(ordered.map((n) => n.id));

  const refs: Record<string, string> = {};
  const refOf = new Map<string, string>();
  ordered.forEach((n, i) => {
    refs[`N${i + 1}`] = n.id;
    refOf.set(n.id, `N${i + 1}`);
  });

  const edges = state.edges
    .filter((e) => included.has(e.src) && included.has(e.dst))
    .slice(0, PROMPT_EDGE_LIMIT);
  edges.forEach((e, i) => {
    refs[`E${i + 1}`] = e.id;
    refOf.set(e.id, `E${i + 1}`);
  });

  const focus = new Set([...core, ...mentioned]);
  const memories = state.memories
    .filter((m) => m.subjectIds.some((id) => focus.has(id)))
    .sort((a, b) => b.importance - a.importance || b.updatedAt.localeCompare(a.updatedAt))
    .slice(0, PROMPT_MEMORY_LIMIT);
  memories.forEach((m, i) => {
    refs[`M${i + 1}`] = m.id;
    refOf.set(m.id, `M${i + 1}`);
  });

  return {
    refs,
    input: {
      userName,
      userRef: state.userNodeId ? (refOf.get(state.userNodeId) ?? null) : null,
      nodes: ordered.map((n) => ({
        ref: refOf.get(n.id)!,
        kind: n.kind,
        name: n.name,
        aliases: n.aliases,
        summary: n.summary,
        attributes: n.attributes,
        locked: n.locked,
      })),
      edges: edges.map((e) => ({
        ref: refOf.get(e.id)!,
        srcRef: refOf.get(e.src)!,
        dstRef: refOf.get(e.dst)!,
        relation: e.relation,
        description: e.description,
        affinity: e.affinity,
        locked: e.locked,
      })),
      memories: memories.map((m) => ({
        ref: refOf.get(m.id)!,
        content: m.content,
        kind: m.kind,
        importance: m.importance,
        locked: m.locked,
      })),
      messages: messages.map((m) => ({
        seq: m.seq,
        speaker: m.speaker,
        role: m.role,
        content: m.content,
      })),
    },
  };
}

export function planStateFrom(
  state: RoomMemoryState,
  refs: Record<string, string>,
  targetSeqs: number[],
): PlanState {
  return {
    nodes: state.nodes,
    edges: state.edges,
    memories: state.memories,
    refs,
    targetSeqs,
    defaultKnowerIds: state.defaultKnowerIds,
  };
}

// ─────────────────────────── 계획 적용 ───────────────────────────

export type ApplySummary = {
  nodes: number;
  nodeUpdates: number;
  edges: number;
  memories: number;
  invalidated: number;
  proposed: number;
};

const json = (v: unknown) => sql`${JSON.stringify(v)}::jsonb`;
const seqArr = (v: number[]) => sql`${`{${v.join(",")}}`}::bigint[]`;
const uuidArr = (v: string[]) => sql`${`{${v.join(",")}}`}::uuid[]`;
const textArr = (v: string[]) =>
  sql`${`{${v.map((s) => `"${s.replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`).join(",")}}`}::text[]`;

/** 계획을 순서대로 적용하고 모든 변경을 memory_ops에 남긴다. 트랜잭션 안에서 부른다 */
export async function applyPlan(
  tx: Exec,
  roomId: string,
  jobId: string | null,
  actions: PlanAction[],
): Promise<ApplySummary> {
  const summary: ApplySummary = {
    nodes: 0,
    nodeUpdates: 0,
    edges: 0,
    memories: 0,
    invalidated: 0,
    proposed: 0,
  };
  const temps = new Map<string, string>();
  const idOf = (k: NodeKey): string | null => ("id" in k ? k.id : (temps.get(k.temp) ?? null));
  const op = (
    name: string,
    table: string,
    targetId: string,
    before: unknown,
    after: unknown,
    status: "applied" | "proposed" = "applied",
  ) =>
    tx.execute(sql`insert into memory_ops (room_id, job_id, actor, op, target_table, target_id, before, after, status)
                   values (${roomId}, ${jobId}, 'auto', ${name}, ${table}, ${targetId},
                           ${before === null ? null : json(before)}, ${json(after)}, ${status})`);

  for (const a of actions) {
    switch (a.type) {
      case "create_node": {
        const [row] = await rows<{ id: string }>(
          tx,
          sql`insert into mem_nodes (room_id, kind, name, aliases, summary, origin, source_seqs)
              values (${roomId}, ${a.kind}, ${a.name}, ${textArr(a.aliases)}, ${a.summary}, 'auto', ${seqArr(a.sourceSeqs)})
              returning id`,
        );
        temps.set(a.temp, row.id);
        await op("add_node", "mem_nodes", row.id, null, {
          kind: a.kind,
          name: a.name,
          aliases: a.aliases,
          summary: a.summary,
          sourceSeqs: a.sourceSeqs,
        });
        summary.nodes++;
        break;
      }
      case "update_node": {
        const [before] = await rows<{
          summary: string;
          attributes: Record<string, string>;
          aliases: string[];
          source_seqs: number[];
        }>(
          tx,
          sql`select summary, attributes, aliases, source_seqs::int[] as source_seqs
                from mem_nodes where id = ${a.id} and room_id = ${roomId} and status = 'active' and not locked
               for update`,
        );
        if (!before) break;
        const after = {
          summary: a.summary ?? before.summary,
          attributes: { ...before.attributes, ...a.attributes },
          aliases: [...before.aliases, ...a.addAliases],
          source_seqs: [...new Set([...before.source_seqs, ...a.sourceSeqs])].sort((x, y) => x - y),
        };
        await tx.execute(sql`update mem_nodes
            set summary = ${after.summary}, attributes = ${json(after.attributes)},
                aliases = ${textArr(after.aliases)}, source_seqs = ${seqArr(after.source_seqs)}
          where id = ${a.id}`);
        await op("update_node", "mem_nodes", a.id, before, after);
        summary.nodeUpdates++;
        break;
      }
      case "create_edge": {
        const src = idOf(a.src);
        const dst = idOf(a.dst);
        if (!src || !dst) break;
        const fromSeq = a.sourceSeqs.length ? Math.min(...a.sourceSeqs) : null;
        const [row] = await rows<{ id: string }>(
          tx,
          sql`insert into mem_edges (room_id, src, dst, relation, description, affinity, origin, source_seqs, valid_from_seq)
              values (${roomId}, ${src}, ${dst}, ${a.relation}, ${a.description}, ${a.affinity}, 'auto',
                      ${seqArr(a.sourceSeqs)}, ${fromSeq})
              returning id`,
        );
        let before: unknown = null;
        if (a.supersedes) {
          const [old] = await rows<Row>(
            tx,
            sql`update mem_edges set status = 'superseded', superseded_by = ${row.id}, valid_to_seq = ${fromSeq}
                 where id = ${a.supersedes} and room_id = ${roomId} and status = 'active' and not locked
                returning id, relation, description, affinity`,
          );
          before = old ?? null;
        }
        await op(before ? "supersede_edge" : "add_edge", "mem_edges", row.id, before, {
          src,
          dst,
          relation: a.relation,
          description: a.description,
          affinity: a.affinity,
          sourceSeqs: a.sourceSeqs,
        });
        summary.edges++;
        break;
      }
      case "create_memory": {
        const subjects = a.subjects.map(idOf).filter((x): x is string => !!x);
        if (!subjects.length) break;
        const knowers = a.knowers.map(idOf).filter((x): x is string => !!x);
        const [row] = await rows<{ id: string }>(
          tx,
          sql`insert into memories (room_id, content, kind, importance, knowledge, story_time, origin, source_seqs)
              values (${roomId}, ${a.content}, ${a.kind}, ${a.importance}, ${a.knowledge}, ${a.storyTime}, 'auto',
                      ${seqArr(a.sourceSeqs)})
              returning id`,
        );
        await tx.execute(sql`insert into memory_subjects (memory_id, node_id)
            select ${row.id}, n from unnest(${uuidArr(subjects)}) n on conflict do nothing`);
        if (a.knowledge === "scoped" && knowers.length) {
          // 아는 사람은 인물 노드만(DB 트리거도 검사한다)
          await tx.execute(sql`insert into memory_knowers (memory_id, node_id)
              select ${row.id}, n.id from mem_nodes n
               where n.id = any(${uuidArr(knowers)}) and n.kind in ('character','user','npc')
              on conflict do nothing`);
        }
        let before: unknown = null;
        if (a.supersedes) {
          const [old] = await rows<Row>(
            tx,
            sql`update memories set status = 'superseded', superseded_by = ${row.id}
                 where id = ${a.supersedes} and room_id = ${roomId} and status = 'active' and not locked
                returning id, content`,
          );
          before = old ?? null;
        }
        await op(before ? "supersede_memory" : "add_memory", "memories", row.id, before, {
          content: a.content,
          kind: a.kind,
          importance: a.importance,
          knowledge: a.knowledge,
          subjects,
          knowers: a.knowledge === "scoped" ? knowers : "everyone",
          storyTime: a.storyTime,
          sourceSeqs: a.sourceSeqs,
        });
        summary.memories++;
        break;
      }
      case "invalidate": {
        const table = a.table === "memories" ? sql`memories` : sql`mem_edges`;
        const [old] = await rows<{ id: string }>(
          tx,
          sql`update ${table} set status = 'invalidated'
               where id = ${a.id} and room_id = ${roomId} and status = 'active' and not locked
              returning id`,
        );
        if (!old) break;
        await op(
          "invalidate",
          a.table,
          a.id,
          { status: "active" },
          { status: "invalidated", reason: a.reason },
        );
        summary.invalidated++;
        break;
      }
      case "propose": {
        await op(a.op, a.table, a.targetId, null, a.after, "proposed");
        summary.proposed++;
        break;
      }
    }
  }
  return summary;
}
