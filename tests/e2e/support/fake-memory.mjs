// E2E 가짜 Supabase의 기억 부분(M2 묶음 A~C1). fake-supabase.mjs가 상태와 도구를 넘겨 만든다.
// 실제 DB 함수의 "모양"만 흉내 낸다 — 규칙의 세부(되감기 무효화 등)는 supabase/tests/*.test.sql이 검사한다.
//  - 방을 만들면 노드(등장 캐릭터·나) + 작품의 원작 기억(canon_*) 복사 (ensure_room_nodes)
//  - room_memory_view(방, since) · room_memory_for_prompt · memory_items
//  - save_memory_item · set_memory_item_state (기억 표, 묶음 C1)
//  - fork_room (여기서 갈라 시작): seq까지의 고른 메시지 + 유효한 기억 복사
//  - GET memory_ops · memory_jobs (새 기억 알림): room_id eq, actor eq, id gt, status in, order id, limit
//  - /rest/v1/canon_nodes · canon_edges · canon_memories : 작품 주인만 쓰기(RLS 흉내)
//  - E2E 전용: /__e2e/memory_fixture(고정 기억), /__e2e/memory_extract(자동 추출 흉내),
import { randomUUID } from "node:crypto";

export function createFakeMemory({
  rooms,
  stories,
  characters,
  personas,
  profiles,
  messages,
  pushMessage,
  send,
  sendRows,
  readBody,
}) {
  /** 작품 id → { nodes, edges, memories } (canon_* 행, snake_case) */
  const canon = new Map();
  const canonOf = (storyId) => {
    if (!canon.has(storyId)) canon.set(storyId, { nodes: [], edges: [], memories: [] });
    return canon.get(storyId);
  };
  let opSeq = 0;
  const now = () => new Date().toISOString();

  function userName(room) {
    const persona = room.persona_id ? personas.get(room.persona_id) : null;
    return persona?.name ?? profiles.get(room.owner_id)?.nickname ?? "나";
  }

  function node(kind, name, extra = {}) {
    return {
      id: randomUUID(),
      kind,
      name,
      aliases: [],
      summary: "",
      attributes: {},
      origin: "canon",
      locked: false,
      status: "active",
      sourceSeqs: [],
      characterId: null,
      layout: null,
      updatedAt: now(),
      ...extra,
    };
  }

  /** ensure_room_nodes 흉내: 등장 캐릭터·나 노드 + 원작 기억 복사 */
  function ensureMem(room) {
    if (room.mem) return room.mem;
    const mem = { nodes: [], edges: [], memories: [], ops: [], jobs: [] };
    room.mem = mem;
    const c = canonOf(room.story_id);
    const map = new Map();
    // 원작 글의 {{user}}는 방의 페르소나 이름으로(20261203000004)
    const fill = (t) => String(t ?? "").replaceAll("{{user}}", userName(room));
    for (const cid of room.participants) {
      const cn = c.nodes.find((n) => n.character_id === cid);
      const n = node("character", characters.get(cid)?.name ?? "?", {
        characterId: cid,
        aliases: cn?.aliases ?? [],
        summary: fill(cn?.summary),
      });
      mem.nodes.push(n);
      if (cn) map.set(cn.id, n.id);
    }
    const cu = c.nodes.find((n) => n.is_user);
    const user = node("user", userName(room), {
      aliases: cu?.aliases ?? [],
      summary: fill(cu?.summary),
    });
    mem.nodes.push(user);
    if (cu) map.set(cu.id, user.id);
    for (const cn of c.nodes) {
      if (map.has(cn.id)) continue;
      const n = node(cn.kind, cn.name, { aliases: cn.aliases ?? [], summary: fill(cn.summary) });
      mem.nodes.push(n);
      map.set(cn.id, n.id);
    }
    for (const e of c.edges) {
      if (!map.has(e.src) || !map.has(e.dst)) continue;
      mem.edges.push(
        edge(map.get(e.src), map.get(e.dst), fill(e.relation), {
          description: fill(e.description),
          affinity: map.get(e.src) === user.id ? null : e.affinity,
        }),
      );
    }
    for (const m of c.memories) {
      mem.memories.push(
        memory(fill(m.content), {
          kind: m.kind,
          importance: m.importance ?? 3,
          knowledge: m.knower_node_ids ? "scoped" : "everyone",
          subjects: (m.subject_node_ids ?? []).filter((x) => map.has(x)).map((x) => map.get(x)),
          knowers: (m.knower_node_ids ?? []).filter((x) => map.has(x)).map((x) => map.get(x)),
        }),
      );
    }
    return mem;
  }

  function edge(src, dst, relation, extra = {}) {
    return {
      id: randomUUID(),
      src,
      dst,
      relation,
      description: "",
      affinity: null,
      origin: "canon",
      locked: false,
      status: "active",
      sourceSeqs: [],
      updatedAt: now(),
      ...extra,
    };
  }
  function memory(content, extra = {}) {
    return {
      id: randomUUID(),
      content,
      kind: "fact",
      importance: 3,
      knowledge: "everyone",
      storyTime: null,
      origin: "canon",
      locked: false,
      pinned: false,
      status: "active",
      sourceSeqs: [],
      subjects: [],
      knowers: [],
      cues: [],
      updatedAt: now(),
      ...extra,
    };
  }
  function op(room, row) {
    const o = { id: ++opSeq, room_id: room.id, status: "applied", created_at: now(), ...row };
    room.mem.ops.push(o);
    return o;
  }

  function ownRoom(body, claims) {
    const room = rooms.get(body?.p_room_id);
    return room && room.owner_id === claims.sub ? room : null;
  }
  const bad = (res, message) => send(res, 400, { code: "22023", message });
  const notFound = (res) => send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });

  function view(room, since) {
    const mem = ensureMem(room);
    const nameOf = (id) => mem.nodes.find((n) => n.id === id);
    const active = messages().filter(
      (m) => m.room_id === room.id && m.is_selected && !m.deleted_at,
    );
    const seqs = active.map((m) => Number(m.seq));
    const users = active.filter((m) => m.role === "user").map((m) => Number(m.seq));
    const gone = (x) =>
      (x.locked || x.origin === "user") &&
      x.sourceSeqs.length > 0 &&
      !x.sourceSeqs.some((s) => seqs.includes(s));
    const rank = (s) => (s === "active" ? 0 : 1);
    return {
      extractedUptoSeq: 0,
      lastSeq: seqs.length ? Math.max(...seqs) : null,
      confirmedSeq: users.length ? Math.max(...users) : null,
      summary: room.summary ?? "",
      summaryLocked: room.summary_locked ?? false,
      summaryUptoSeq: 0,
      nodes: mem.nodes
        .filter((n) => n.status !== "merged")
        .sort((a, b) => rank(a.status) - rank(b.status))
        .map((n) => ({ ...n, sourceGone: gone(n) })),
      edges: mem.edges
        .slice()
        .sort((a, b) => rank(a.status) - rank(b.status))
        .map((e) => ({
          ...e,
          srcName: nameOf(e.src)?.name ?? "?",
          dstName: nameOf(e.dst)?.name ?? "?",
          srcKind: nameOf(e.src)?.kind ?? "npc",
          sourceGone: gone(e),
        })),
      memories: mem.memories
        .slice()
        .reverse()
        .sort((a, b) => rank(a.status) - rank(b.status))
        .map((m) => ({ ...m, sourceGone: gone(m) })),
      latestOpId: mem.ops.reduce((m, o) => Math.max(m, o.id), 0),
      highlightIds:
        since == null
          ? []
          : [
              ...new Set(
                mem.ops.filter((o) => o.id > since && o.actor === "auto").map((o) => o.target_id),
              ),
            ],
      lastJob: null,
      lastSummaryJob: null,
    };
  }

  function forPrompt(room, characterId) {
    const mem = ensureMem(room);
    const speaker = mem.nodes.find((n) => n.characterId === characterId && n.status === "active");
    const user = mem.nodes.find((n) => n.kind === "user" && n.status === "active");
    return {
      summary: room.summary ?? "",
      speakerNodeId: speaker?.id ?? null,
      userNodeId: user?.id ?? null,
      nodes: mem.nodes.filter((n) => n.status === "active"),
      edges: mem.edges.filter((e) => e.status === "active"),
      memories: mem.memories.filter(
        (m) =>
          m.status === "active" &&
          (m.knowledge === "everyone" || (speaker && m.knowers.includes(speaker.id))),
      ),
    };
  }

  /** E2E 고정 기억(M2 묶음 B): 캐릭터 → 나 관계 1개, 기억 2개(하나는 고양이 언급), 줄거리 */
  function fixture(room) {
    const mem = ensureMem(room);
    const char = mem.nodes.find((n) => n.kind === "character");
    const user = mem.nodes.find((n) => n.kind === "user");
    const cat = node("npc", "모카", {
      aliases: ["고양이"],
      summary: "찻집 고양이",
      origin: "auto",
      sourceSeqs: [4],
    });
    mem.nodes.push(cat);
    mem.edges.push(
      edge(char.id, user.id, "단골 손님", { affinity: 30, origin: "auto", sourceSeqs: [3] }),
    );
    mem.memories.push(
      memory("손님은 유자차를 좋아한다", {
        kind: "preference",
        importance: 4,
        origin: "auto",
        sourceSeqs: [3],
        subjects: [user.id],
        cues: ["유자차", "따뜻한 차"],
      }),
      memory("찻집 고양이 이름은 모카다", { origin: "auto", sourceSeqs: [4], subjects: [cat.id] }),
    );
    room.summary = room.summary || "손님은 비 오는 날마다 찻집에 들렀다.";
  }

  /**
   * 그래프 보강 E2E(묶음 D, 2026-12-04): 고정 기억 + 장소 "시계탑"과 셋이 함께 나온 기억(연한 선),
   * 캐릭터 → 나 관계의 이전 모습 "경계 −10"(1~3번 메시지, 지금 "단골 손님"으로 대체됨)
   */
  function graph(room) {
    fixture(room);
    const mem = ensureMem(room);
    const char = mem.nodes.find((n) => n.kind === "character");
    const cat = mem.nodes.find((n) => n.name === "모카");
    const tower = node("place", "시계탑", { summary: "광장의 낡은 시계탑", origin: "auto" });
    mem.nodes.push(tower);
    mem.memories.push(
      memory("리아는 시계탑 아래에서 모카를 주웠다", {
        kind: "event",
        origin: "auto",
        sourceSeqs: [2],
        subjects: [char.id, tower.id, cat.id],
      }),
    );
    const now = mem.edges.find((e) => e.status === "active" && e.relation === "단골 손님");
    now.validFromSeq = 3;
    mem.edges.push(
      edge(now.src, now.dst, "경계", {
        affinity: -10,
        origin: "auto",
        status: "superseded",
        supersededBy: now.id,
        validFromSeq: 1,
        validToSeq: 3,
      }),
    );
  }

  /** 자동 추출 흉내(새 기억 알림 E2E): 기억 1개 + 관계 1개를 actor=auto 기록과 함께 */
  function extract(room) {
    const mem = ensureMem(room);
    const char = mem.nodes.find((n) => n.kind === "character");
    const user = mem.nodes.find((n) => n.kind === "user");
    const m = memory("손님은 우산을 두고 갔다", {
      kind: "event",
      origin: "auto",
      sourceSeqs: [3],
      subjects: [user.id],
    });
    mem.memories.push(m);
    op(room, { actor: "auto", op: "add_memory", target_table: "memories", target_id: m.id });
    const e = edge(char.id, user.id, "친한 단골", {
      affinity: 40,
      origin: "auto",
      sourceSeqs: [3],
    });
    mem.edges.push(e);
    op(room, { actor: "auto", op: "add_edge", target_table: "mem_edges", target_id: e.id });
    return { memoryId: m.id, edgeId: e.id };
  }

  const listOf = (mem, table) =>
    table === "memories" ? mem.memories : table === "mem_nodes" ? mem.nodes : mem.edges;

  function saveItem(room, body, res) {
    const mem = ensureMem(room);
    const table = body.p_table;
    const d = body.p_data ?? {};
    const list = listOf(mem, table);
    let item = body.p_id ? list.find((x) => x.id === body.p_id && x.status === "active") : null;
    if (body.p_id && !item) return bad(res, "항목을 찾을 수 없어요");
    const isNew = !item;
    if (table === "mem_nodes") {
      const name = d.name !== undefined ? String(d.name).trim() : item?.name;
      const key = (s) => s.replace(/\s+/g, "").toLowerCase();
      if (!name) return bad(res, "이름이 필요해요");
      if (
        mem.nodes.some(
          (n) => n.status === "active" && n.id !== item?.id && key(n.name) === key(name),
        )
      )
        return bad(res, "같은 이름이 이미 있어요");
      item ??= node(d.kind ?? "npc", name, { origin: "user" });
      Object.assign(item, {
        name,
        ...(d.kind && !["character", "user"].includes(item.kind) ? { kind: d.kind } : {}),
        ...(d.aliases ? { aliases: d.aliases } : {}),
        ...(d.summary !== undefined ? { summary: d.summary } : {}),
        ...(d.attributes ? { attributes: d.attributes } : {}),
      });
    } else if (table === "mem_edges") {
      if (isNew) {
        if (!d.src || !d.dst || d.src === d.dst)
          return bad(res, "누가 누구에게인지 서로 다른 둘을 골라 주세요");
        if (mem.edges.some((e) => e.status === "active" && e.src === d.src && e.dst === d.dst))
          return bad(res, "이미 있는 관계예요. 그 관계를 고쳐 주세요");
        item = edge(d.src, d.dst, d.relation, { origin: "user" });
      }
      const srcKind = mem.nodes.find((n) => n.id === item.src)?.kind;
      Object.assign(item, {
        ...(d.relation !== undefined ? { relation: d.relation } : {}),
        ...(d.description !== undefined ? { description: d.description } : {}),
        ...(d.affinity !== undefined ? { affinity: d.affinity } : {}),
      });
      if (srcKind === "user") item.affinity = null;
    } else {
      item ??= memory(d.content, { origin: "user" });
      Object.assign(item, Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)));
      if (item.knowledge === "scoped" && !item.knowers.length)
        return bad(res, '아는 사람을 한 명 이상 고르거나 "모두 앎"으로 두세요');
    }
    item.locked = true;
    item.updatedAt = now();
    if (isNew) list.push(item);
    op(room, {
      actor: "user",
      op: isNew ? "user_add" : "user_edit",
      target_table: table,
      target_id: item.id,
    });
    return send(res, 200, item.id);
  }

  function setState(room, body, res) {
    const mem = ensureMem(room);
    const item = listOf(mem, body.p_table).find((x) => x.id === body.p_id);
    if (!item) return bad(res, "항목을 찾을 수 없어요");
    const action = body.p_action;
    if (action === "delete") {
      if (["character", "user"].includes(item.kind) && body.p_table === "mem_nodes")
        return bad(res, "캐릭터와 나는 지울 수 없어요");
      item.status = "invalidated";
      if (body.p_table === "mem_nodes") {
        for (const e of mem.edges)
          if (e.status === "active" && (e.src === item.id || e.dst === item.id))
            e.status = "invalidated";
      }
    } else if (action === "restore") {
      if (item.status !== "invalidated") return bad(res, "지운 항목만 되살릴 수 있어요");
      item.status = "active";
    } else item.locked = action === "lock";
    op(room, {
      actor: "user",
      op: `user_${action}`,
      target_table: body.p_table,
      target_id: item.id,
    });
    return send(res, 200, null);
  }

  /** fork_room 흉내: seq까지의 고른 메시지 + 유효한 기억(근거가 seq 이하이거나 잠긴·직접 항목) */
  function fork(room, body, res) {
    const seq = Number(body.p_seq);
    const msgs = messages().filter((m) => m.room_id === room.id && m.is_selected && !m.deleted_at);
    if (!msgs.some((m) => Number(m.seq) === seq))
      return send(res, 400, { code: "P0002", message: "메시지를 찾을 수 없습니다" });
    const mem = ensureMem(room);
    const id = randomUUID();
    const title = `${(room.title ?? stories.get(room.story_id)?.title ?? "대화").slice(0, 45)} (분기)`;
    const copy = {
      ...room,
      id,
      title,
      next_seq: seq + 1,
      intro_last_seq: Math.min(room.intro_last_seq, seq),
      created_at: now(),
      last_message_at: now(),
      mem: undefined,
    };
    const keep = (x) => x.locked || x.origin !== "auto" || x.sourceSeqs.every((s) => s <= seq);
    const map = new Map();
    const clone = (x) => {
      const y = { ...x, id: randomUUID() };
      map.set(x.id, y.id);
      return y;
    };
    const nodes = mem.nodes.filter(keep).map(clone);
    copy.mem = {
      nodes,
      edges: mem.edges
        .filter((e) => keep(e) && map.has(e.src) && map.has(e.dst))
        .map((e) => ({ ...clone(e), src: map.get(e.src), dst: map.get(e.dst) })),
      memories: mem.memories.filter(keep).map((m) => ({
        ...clone(m),
        subjects: m.subjects.filter((x) => map.has(x)).map((x) => map.get(x)),
        knowers: m.knowers.filter((x) => map.has(x)).map((x) => map.get(x)),
      })),
      ops: [],
      jobs: [],
    };
    rooms.set(id, copy);
    for (const m of msgs.filter((x) => Number(x.seq) <= seq).sort((a, b) => a.seq - b.seq)) {
      pushMessage({ ...m, id: randomUUID(), room_id: id, variant: 0 });
    }
    return send(res, 200, id);
  }

  // ───────────── REST: memory_ops · memory_jobs ─────────────
  function readOps(url, claims, res, req) {
    const p = url.searchParams;
    const room = rooms.get(p.get("room_id")?.replace(/^eq\./, ""));
    if (!room || room.owner_id !== claims.sub) return sendRows(req, res, []);
    const mem = ensureMem(room);
    if (url.pathname.endsWith("memory_jobs")) return sendRows(req, res, mem.jobs);
    let rows = mem.ops.slice();
    const actor = p.get("actor");
    if (actor?.startsWith("eq.")) rows = rows.filter((o) => o.actor === actor.slice(3));
    const gt = p.get("id");
    if (gt?.startsWith("gt.")) rows = rows.filter((o) => o.id > Number(gt.slice(3)));
    if (p.get("order")?.startsWith("id.desc")) rows.reverse();
    const limit = Number(p.get("limit"));
    if (limit > 0) rows = rows.slice(0, limit);
    return sendRows(req, res, rows);
  }

  // ───────────── REST: canon_* ─────────────
  async function handleCanon(req, res, url, claims) {
    const table = url.pathname.split("/").pop();
    const p = url.searchParams;
    const owns = (sid) => stories.get(sid)?.owner_id === claims.sub;
    const key = table === "canon_nodes" ? "nodes" : table === "canon_edges" ? "edges" : "memories";
    const returnRows = req.headers.prefer?.includes("return=representation");
    const filter = (rows) =>
      rows.filter((r) => {
        for (const [k, v] of p) {
          if (["select", "order", "limit"].includes(k)) continue;
          if (v.startsWith("eq.") && String(r[k]) !== v.slice(3)) return false;
        }
        return true;
      });
    const all = () =>
      [...canon.entries()].flatMap(([sid, c]) =>
        owns(sid) ? c[key].map((r) => ({ ...r, story_id: sid })) : [],
      );
    if (req.method === "GET") return sendRows(req, res, filter(all()));
    if (req.method === "POST") {
      const body = await readBody(req);
      // PostgREST: `columns=`가 있으면 행에 없는 키는 기본값이 아니라 null → not null 칸이면 400(23502)
      const cols = (p.get("columns") ?? "")
        .split(",")
        .map((c) => c.replace(/"/g, ""))
        .filter(Boolean);
      const list = (Array.isArray(body) ? body : [body]).map((r) => ({
        ...Object.fromEntries(cols.map((c) => [c, null])),
        ...r,
      }));
      const notNull = {
        nodes: ["kind", "name", "is_user"],
        edges: ["src", "dst", "relation"],
        memories: ["content", "kind"],
      }[key];
      if (list.some((r) => notNull.some((c) => c in r && r[c] === null)))
        return send(res, 400, {
          code: "23502",
          message: "null value violates not-null constraint",
        });
      if (list.some((r) => !owns(r.story_id)))
        return send(res, 403, {
          code: "42501",
          message: "new row violates row-level security policy",
        });
      const saved = list.map((r) => {
        const row = {
          id: randomUUID(),
          aliases: [],
          summary: null,
          character_id: null,
          is_user: false,
          description: null,
          affinity: null,
          ...r,
        };
        canonOf(r.story_id)[key].push(row);
        return row;
      });
      return returnRows ? sendRows(req, res, saved, 201) : send(res, 201);
    }
    if (req.method === "PATCH") {
      const body = await readBody(req);
      const rows = filter(all());
      for (const r of rows) {
        const real = canonOf(r.story_id)[key].find((x) => x.id === r.id);
        Object.assign(real, body);
      }
      const out = rows.map((r) => canonOf(r.story_id)[key].find((x) => x.id === r.id));
      return returnRows || p.get("select") ? sendRows(req, res, out) : send(res, 204);
    }
    if (req.method === "DELETE") {
      const rows = filter(all());
      for (const r of rows) {
        const c = canonOf(r.story_id);
        c[key] = c[key].filter((x) => x.id !== r.id);
        if (key === "nodes") c.edges = c.edges.filter((e) => e.src !== r.id && e.dst !== r.id);
      }
      return send(res, 204);
    }
  }

  /** 그래프 성능(M2-9): 노드를 count개까지 채운다(인물·장소 섞어서), 관계는 캐릭터 둘레 + 사슬 */
  function big(room, count) {
    const mem = ensureMem(room);
    const char = mem.nodes.find((n) => n.kind === "character");
    const kinds = ["npc", "place", "item", "npc", "group"];
    let prev = char;
    for (let i = mem.nodes.length; i < count; i++) {
      const n = node(kinds[i % kinds.length], `인물${i}`, { origin: "auto", sourceSeqs: [i] });
      mem.nodes.push(n);
      mem.edges.push(
        edge(i % 4 === 0 ? char.id : prev.id, n.id, `관계${i}`, {
          affinity: (i % 7) * 10 - 30,
          origin: "auto",
        }),
      );
      prev = n;
    }
  }

  /** set_node_layout 흉내: {노드 id: {x, y} | null} — 위치만 바꾸고 잠그지 않는다 */
  function setLayout(room, body, res) {
    const mem = ensureMem(room);
    let n = 0;
    for (const [id, p] of Object.entries(body.p_layout ?? {})) {
      const node = mem.nodes.find((x) => x.id === id);
      if (!node) continue;
      node.layout = p ? { x: Math.round(p.x * 10) / 10, y: Math.round(p.y * 10) / 10 } : null;
      n += 1;
    }
    return send(res, 200, n);
  }

  return {
    ensureMem,
    setLayout,
    big,
    view,
    forPrompt,
    fixture,
    graph,
    extract,
    ownRoom,
    notFound,
    saveItem,
    setState,
    fork,
    readOps,
    handleCanon,
  };
}
