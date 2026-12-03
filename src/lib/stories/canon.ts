import "server-only";

import { createClient } from "@/lib/supabase/server";

/**
 * 원작 기억(M2-14, F-CR-5): 작품에 미리 넣는 인물·관계(호감도)·기억. 새 채팅방을 만들 때
 * DB 함수 private.ensure_room_nodes가 방의 기억으로 복사한다(origin='canon', 묶음 A).
 * 테이블 canon_nodes·canon_edges·canon_memories는 작품 주인만 쓰기(RLS). 여기서는 사용자 JWT로 읽고 쓴다.
 * - 등장 캐릭터마다 인물 노드(character_id)와 {{user}} 노드(is_user)는 화면을 열 때 없으면 만든다 —
 *   관계·기억이 그 노드를 가리켜야 방에서 캐릭터·나 노드로 이어진다.
 * - {{user}} 노드의 이름은 원작에서 정하지 않는다: 방을 만들 때 고른 페르소나 이름(없으면 닉네임)이 된다.
 *   그래서 화면에는 저장된 값(예전에 만든 것은 "나")과 상관없이 늘 `{{user}}`로 보여 준다.
 *   원작 글(기억·관계·설명)의 `{{user}}`는 방에 복사할 때 그 이름으로 바뀐다(20261203000004).
 * - 기억의 주제·아는 사람은 노드 id 배열(knower_node_ids가 null이면 모두 앎).
 */

/** 원작에서 "대화할 사용자(페르소나)" 자리. 캐릭터 소개·예시 대화와 같은 자리표시자 */
export const USER_PLACEHOLDER = "{{user}}";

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
  const COLUMNS = "id, kind, name, aliases, summary, character_id, is_user";
  // 같은 렌더에서 같은 GET을 두 번 하면 Next가 첫 결과를 재사용한다(요청 메모이제이션) —
  // 만든 뒤 다시 읽지 않고 insert·update가 돌려준 행으로 고친다.
  const { data, error } = await supabase
    .from("canon_nodes")
    .select(COLUMNS)
    .eq("story_id", storyId)
    .order("name");
  if (error) throw new Error(`원작 기억을 읽지 못했습니다: ${error.message}`);
  const nodes = (data ?? []) as NodeRow[];

  const inserts: Record<string, unknown>[] = [];
  for (const c of characters) {
    const node = nodes.find((n) => n.character_id === c.id);
    if (!node)
      inserts.push({
        story_id: storyId,
        kind: "character",
        name: c.name,
        character_id: c.id,
        is_user: false,
      });
    else if (node.name !== c.name) {
      await supabase.from("canon_nodes").update({ name: c.name }).eq("id", node.id);
      node.name = c.name;
    }
  }
  if (!nodes.some((n) => n.is_user)) {
    inserts.push({
      story_id: storyId,
      kind: "user",
      name: USER_PLACEHOLDER,
      character_id: null,
      is_user: true,
    });
  }
  // 여러 행 insert는 supabase-js가 `columns=`(모든 행의 키 합)를 붙이고, PostgREST는 행에 없는 키를
  // 기본값이 아니라 null로 채운다 → is_user(not null)가 빠진 행은 400. 그래서 행마다 키를 모두 적는다.
  if (inserts.length) {
    const { data: added, error: insError } = await supabase
      .from("canon_nodes")
      .insert(inserts)
      .select(COLUMNS);
    if (insError) throw new Error(`원작 인물을 만들지 못했습니다: ${insError.message}`);
    nodes.push(...((added ?? []) as NodeRow[]));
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
    nodes: nodes
      .sort((a, b) => order(a) - order(b) || a.name.localeCompare(b.name, "ko"))
      .map((n) => ({
        id: n.id,
        kind: n.is_user ? "user" : n.kind,
        name: n.is_user ? USER_PLACEHOLDER : n.name,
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
