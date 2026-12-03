"use server";

import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";

/**
 * 원작 기억 입력(M2-14)의 서버 액션. 작품 주인만(RLS canon_*_insert/update/delete = owns_story).
 * 원작 기억은 새 방에 복사되는 "틀"이라 지우기는 실제 삭제다(방의 기억처럼 무효·잠금이 없다).
 * 이미 만든 방에는 영향이 없다 — 복사는 방을 만들 때 한 번.
 */
export type CanonResult = { ok: true } | { ok: false; error: string };

const idSchema = z.uuid();
const tableSchema = z.enum(["canon_nodes", "canon_edges", "canon_memories"]);
type CanonTable = z.infer<typeof tableSchema>;

const nodeData = z.object({
  name: z.string().trim().min(1, "이름을 써 주세요").max(40, "이름은 40자까지예요"),
  kind: z.enum(["npc", "place", "item", "event", "group", "concept"]).optional(),
  aliases: z.array(z.string().trim().min(1).max(40)).max(10, "별칭은 10개까지예요"),
  summary: z.string().trim().max(300, "설명은 300자까지예요"),
});
const edgeData = z.object({
  src: idSchema,
  dst: idSchema,
  relation: z.string().trim().min(1, "관계 이름을 써 주세요").max(30, "관계 이름은 30자까지예요"),
  description: z.string().trim().max(150, "관계 설명은 150자까지예요"),
  affinity: z.number().int().min(-100).max(100).nullable(),
});
const memoryData = z.object({
  content: z.string().trim().min(1, "기억 내용을 써 주세요").max(300, "기억은 300자까지예요"),
  kind: z.enum(["fact", "event", "promise", "secret", "preference", "status", "thread"]),
  importance: z.number().int().min(1).max(5),
  subjects: z.array(idSchema).min(1, "누구·무엇에 대한 기억인지 골라 주세요").max(10),
  knowledge: z.enum(["everyone", "scoped"]),
  knowers: z.array(idSchema).max(20),
});

async function storyNodes(storyId: string) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("canon_nodes")
    .select("id, kind, is_user, character_id")
    .eq("story_id", storyId);
  return { supabase, nodes: error ? null : (data ?? []) };
}

export async function saveCanonItem(
  storyId: string,
  table: CanonTable,
  id: string | null,
  data: unknown,
): Promise<CanonResult> {
  await requireProfile();
  if (
    !idSchema.safeParse(storyId).success ||
    !tableSchema.safeParse(table).success ||
    (id !== null && !idSchema.safeParse(id).success)
  ) {
    return { ok: false, error: "잘못된 요청이에요." };
  }
  const { supabase, nodes } = await storyNodes(storyId);
  if (!nodes) return { ok: false, error: "작품을 찾을 수 없어요." };
  const nodeById = new Map(nodes.map((n) => [n.id as string, n]));

  let row: Record<string, unknown>;
  if (table === "canon_nodes") {
    const p = nodeData.safeParse(data);
    if (!p.success)
      return { ok: false, error: p.error.issues[0]?.message ?? "입력을 확인해 주세요." };
    const target = id ? nodeById.get(id) : null;
    if (id && !target) return { ok: false, error: "인물을 찾을 수 없어요." };
    const fixed = target && (target.is_user || target.character_id);
    // 캐릭터 노드 이름은 캐릭터를, "나"는 방의 페르소나 이름을 따라간다. 별칭·설명만 고친다
    row = fixed
      ? { aliases: p.data.aliases, summary: p.data.summary }
      : {
          name: p.data.name,
          kind: p.data.kind ?? "npc",
          aliases: p.data.aliases,
          summary: p.data.summary,
        };
  } else if (table === "canon_edges") {
    const p = edgeData.safeParse(data);
    if (!p.success)
      return { ok: false, error: p.error.issues[0]?.message ?? "입력을 확인해 주세요." };
    const src = nodeById.get(p.data.src);
    if (!src || !nodeById.has(p.data.dst) || p.data.src === p.data.dst) {
      return { ok: false, error: "누가 누구에게인지 서로 다른 둘을 골라 주세요." };
    }
    row = {
      src: p.data.src,
      dst: p.data.dst,
      relation: p.data.relation,
      description: p.data.description,
      affinity: src.is_user ? null : p.data.affinity, // "나 → 캐릭터"는 숫자 없음(묶음 A 결정)
    };
  } else {
    const p = memoryData.safeParse(data);
    if (!p.success)
      return { ok: false, error: p.error.issues[0]?.message ?? "입력을 확인해 주세요." };
    const people = (ids: string[]) =>
      ids.every((x) => {
        const n = nodeById.get(x);
        return n && (n.is_user || ["character", "npc"].includes(n.kind as string));
      });
    if (!p.data.subjects.every((x) => nodeById.has(x))) {
      return { ok: false, error: "인물을 찾을 수 없어요. 새로 고침 해 보세요." };
    }
    if (p.data.knowledge === "scoped" && (!p.data.knowers.length || !people(p.data.knowers))) {
      return { ok: false, error: '아는 사람을 한 명 이상 고르거나 "모두 앎"으로 두세요.' };
    }
    row = {
      content: p.data.content,
      kind: p.data.kind,
      importance: p.data.importance,
      subject_node_ids: p.data.subjects,
      knower_node_ids: p.data.knowledge === "everyone" ? null : p.data.knowers,
    };
  }

  const q = id
    ? supabase.from(table).update(row).eq("id", id).eq("story_id", storyId).select("id")
    : supabase
        .from(table)
        .insert({ ...row, story_id: storyId })
        .select("id");
  const { data: saved, error } = await q;
  if (error || !saved?.length) {
    console.error("[canon] 저장 실패", error);
    return { ok: false, error: "저장하지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  return { ok: true };
}

export async function deleteCanonItem(
  storyId: string,
  table: CanonTable,
  id: string,
): Promise<CanonResult> {
  await requireProfile();
  if (
    !idSchema.safeParse(storyId).success ||
    !idSchema.safeParse(id).success ||
    !tableSchema.safeParse(table).success
  ) {
    return { ok: false, error: "잘못된 요청이에요." };
  }
  const { supabase, nodes } = await storyNodes(storyId);
  if (!nodes) return { ok: false, error: "작품을 찾을 수 없어요." };
  if (table === "canon_nodes") {
    const n = nodes.find((x) => x.id === id);
    if (n && (n.is_user || n.character_id)) {
      return { ok: false, error: "등장 캐릭터와 나는 지울 수 없어요." };
    }
  }
  const { error } = await supabase.from(table).delete().eq("id", id).eq("story_id", storyId);
  if (error) {
    console.error("[canon] 지우기 실패", error);
    return { ok: false, error: "지우지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  if (table === "canon_nodes") {
    // 관계는 FK로 함께 지워진다. 기억의 주제·아는 사람 배열에서는 빼고, 주제가 없어진 기억은 지운다
    const { data: mems } = await supabase
      .from("canon_memories")
      .select("id, subject_node_ids, knower_node_ids")
      .eq("story_id", storyId);
    for (const m of mems ?? []) {
      const subjects = (m.subject_node_ids ?? []) as string[];
      const knowers = m.knower_node_ids as string[] | null;
      if (!subjects.includes(id) && !knowers?.includes(id)) continue;
      const nextSubjects = subjects.filter((x) => x !== id);
      if (!nextSubjects.length) {
        await supabase.from("canon_memories").delete().eq("id", m.id);
      } else {
        await supabase
          .from("canon_memories")
          .update({
            subject_node_ids: nextSubjects,
            knower_node_ids: knowers ? knowers.filter((x) => x !== id) : null,
          })
          .eq("id", m.id);
      }
    }
  }
  return { ok: true };
}
