import "server-only";

import { createClient } from "@/lib/supabase/server";

/**
 * 원작 기억(M2-14, F-CR-5): 작품에 미리 넣는 인물·관계(호감도)·기억. 새 채팅방을 만들 때
 * DB 함수 private.ensure_room_nodes가 방의 기억으로 복사한다(origin='canon', 묶음 A).
 * 테이블 canon_nodes·canon_edges·canon_memories는 작품 주인만 쓰기(RLS). 여기서는 사용자 JWT로 읽고 쓴다.
 * - 등장 캐릭터마다 인물 노드(character_id)와 "나" 노드(is_user)는 화면을 열 때 없으면 만든다 —
 *   관계·기억이 그 노드를 가리켜야 방에서 캐릭터·나 노드로 이어진다.
 * - 기억의 주제·아는 사람은 노드 id 배열(knower_node_ids가 null이면 모두 앎).
 */

export type CanonNode = {
  id: string;
  kind: string;
  name: string;
  aliases: string[];
  summary: string;
  characterId: string | null;
  isUser: boolean;
};
export type CanonEdge = {
  id: string;
  src: string;
  dst: string;
  relation: string;
  description: string;
  affinity: number | null;
};
export type CanonMemory = {
  id: string;
  content: string;
  kind: string;
  importance: number;
  subjects: string[];
  /** null = 모두 앎 */
  knowers: string[] | null;
};
export type Canon = { nodes: CanonNode[]; edges: CanonEdge[]; memories: CanonMemory[] };

type NodeRow = {
  id: string;
  kind: string;
  name: string;
  aliases: string[] | null;
  summary: string | null;
  character_id: string | null;
  is_user: boolean;
};

/** 등장 캐릭터·나 노드를 맞추고(없으면 만들고, 캐릭터 이름이 바뀌었으면 따라감) 원작 기억 전체를 읽는다 */
export async function loadCanon(
  storyId: string,
  characters: { id: string; name: string }[],
): Promise<Canon> {
  const supabase = await createClient();
  const read = () =>
    supabase
      .from("canon_nodes")
      .select("id, kind, name, aliases, summary, character_id, is_user")
      .eq("story_id", storyId)
      .order("name");
  let { data: nodes, error } = await read();
  if (error) throw new Error(`원작 기억을 읽지 못했습니다: ${error.message}`);
  const rows = (nodes ?? []) as NodeRow[];

  const inserts: Record<string, unknown>[] = [];
  let changed = false;
  for (const c of characters) {
    const node = rows.find((n) => n.character_id === c.id);
    if (!node)
      inserts.push({ story_id: storyId, kind: "character", name: c.name, character_id: c.id });
    else if (node.name !== c.name) {
      await supabase.from("canon_nodes").update({ name: c.name }).eq("id", node.id);
      changed = true;
    }
  }
  if (!rows.some((n) => n.is_user)) {
    inserts.push({ story_id: storyId, kind: "user", name: "나", is_user: true });
  }
  if (inserts.length) {
    const { error: insError } = await supabase.from("canon_nodes").insert(inserts);
    if (insError) throw new Error(`원작 인물을 만들지 못했습니다: ${insError.message}`);
    changed = true;
  }
  if (changed) {
    ({ data: nodes, error } = await read());
    if (error) throw new Error(`원작 기억을 읽지 못했습니다: ${error.message}`);
  }

  const [edges, memories] = await Promise.all([
    supabase
      .from("canon_edges")
      .select("id, src, dst, relation, description, affinity")
      .eq("story_id", storyId),
    supabase
      .from("canon_memories")
      .select("id, content, kind, importance, subject_node_ids, knower_node_ids")
      .eq("story_id", storyId),
  ]);
  if (edges.error || memories.error) {
    throw new Error(`원작 기억을 읽지 못했습니다: ${(edges.error ?? memories.error)?.message}`);
  }

  const order = (n: NodeRow) => (n.kind === "character" ? 0 : n.is_user ? 1 : 2);
  return {
    nodes: ((nodes ?? []) as NodeRow[])
      .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, "ko"))
      .map((n) => ({
        id: n.id,
        kind: n.is_user ? "user" : n.kind,
        name: n.name,
        aliases: n.aliases ?? [],
        summary: n.summary ?? "",
        characterId: n.character_id,
        isUser: n.is_user,
      })),
    edges: (edges.data ?? []).map((e) => ({
      id: e.id,
      src: e.src,
      dst: e.dst,
      relation: e.relation,
      description: e.description ?? "",
      affinity: e.affinity,
    })),
    memories: (memories.data ?? []).map((m) => ({
      id: m.id,
      content: m.content,
      kind: m.kind,
      importance: m.importance ?? 3,
      subjects: m.subject_node_ids ?? [],
      knowers: m.knower_node_ids,
    })),
  };
}
