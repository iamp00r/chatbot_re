"use server";

import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { countMemoryNews, type MemoryNews, type MemoryNewsOp } from "@/lib/memory/view";
import { createClient } from "@/lib/supabase/server";

/**
 * 기억 표(M2 묶음 C1)의 서버 액션. 모두 사용자 JWT로 DB 함수를 부른다 — 함수가 방 주인을 확인하고
 * memory_ops(사용자에게는 읽기 전용)에 기록을 남긴다(security definer). 입력 검사는 여기서 한 번, DB가 한 번 더.
 *  - saveMemoryItem: 추가·고치기 → 자동 잠금 (M2-6)
 *  - setMemoryItemState: 지우기·되살리기·잠그기·잠금 풀기
 *  - getMemoryNews: 답 뒤 새 기억 알림 (M2-10)
 *  - forkRoomAt: 여기서 갈라 시작 (M2-15)
 *  - saveNodeLayout: 그래프에서 끌어 옮긴 위치 저장 (M2-9, 잠그지 않음)
 */

export type MemoryActionResult = { ok: true } | { ok: false; error: string };
export type SaveMemoryResult = { ok: true; id: string } | { ok: false; error: string };

const idSchema = z.uuid();
const tableSchema = z.enum(["memories", "mem_nodes", "mem_edges"]);
export type MemoryTable = z.infer<typeof tableSchema>;

const memoryData = z
  .object({
    content: z.string().trim().min(1, "기억 내용을 써 주세요").max(300, "기억은 300자까지예요"),
    kind: z.enum(["fact", "event", "promise", "secret", "preference", "status", "thread"]),
    importance: z.number().int().min(1).max(5),
    knowledge: z.enum(["everyone", "scoped"]),
    subjects: z.array(idSchema).min(1, "누구·무엇에 대한 기억인지 골라 주세요").max(10),
    knowers: z.array(idSchema).max(20),
    pinned: z.boolean(),
    storyTime: z.string().trim().max(40).nullable(),
  })
  .partial();
const nodeData = z
  .object({
    name: z.string().trim().min(1, "이름을 써 주세요").max(40, "이름은 40자까지예요"),
    kind: z.enum(["character", "user", "npc", "place", "item", "event", "group", "concept"]),
    aliases: z.array(z.string().trim().max(40)).max(10, "별칭은 10개까지예요"),
    summary: z.string().trim().max(300, "설명은 300자까지예요"),
    attributes: z.record(z.string().trim().min(1).max(30), z.string().trim().max(100)),
  })
  .partial();
const edgeData = z
  .object({
    src: idSchema,
    dst: idSchema,
    relation: z.string().trim().min(1, "관계 이름을 써 주세요").max(30, "관계 이름은 30자까지예요"),
    description: z.string().trim().max(150, "관계 설명은 150자까지예요"),
    affinity: z.number().int().min(-100).max(100).nullable(),
  })
  .partial();

const DATA_SCHEMA = { memories: memoryData, mem_nodes: nodeData, mem_edges: edgeData } as const;

type DbError = { code?: string; message?: string } | null;

/** DB 함수 오류 → 화면 문구. 22023은 DB가 쓴 한국어 문구 그대로 */
function messageOf(error: DbError, fallback: string): string {
  if (error?.code === "22023" && error.message) return error.message;
  if (error?.code === "P0002") return "찾을 수 없어요. 새로 고침 해 보세요.";
  return fallback;
}

export async function saveMemoryItem(
  roomId: string,
  table: MemoryTable,
  id: string | null,
  data: unknown,
): Promise<SaveMemoryResult> {
  await requireProfile();
  const t = tableSchema.safeParse(table);
  if (
    !idSchema.safeParse(roomId).success ||
    !t.success ||
    (id !== null && !idSchema.safeParse(id).success)
  ) {
    return { ok: false, error: "잘못된 요청이에요." };
  }
  const parsed = DATA_SCHEMA[t.data].safeParse(data);
  if (!parsed.success) {
    return { ok: false, error: parsed.error.issues[0]?.message ?? "입력을 확인해 주세요." };
  }
  const supabase = await createClient();
  const { data: newId, error } = await supabase.rpc("save_memory_item", {
    p_room_id: roomId,
    p_table: t.data,
    p_id: id,
    p_data: parsed.data,
  });
  if (error || typeof newId !== "string") {
    if (error?.code !== "22023") console.error("[memory] 저장 실패", error);
    return { ok: false, error: messageOf(error, "저장하지 못했어요. 잠시 뒤 다시 시도하세요.") };
  }
  return { ok: true, id: newId };
}

export async function setMemoryItemState(
  roomId: string,
  table: MemoryTable,
  id: string,
  action: "delete" | "restore" | "lock" | "unlock",
): Promise<MemoryActionResult> {
  await requireProfile();
  if (
    !idSchema.safeParse(roomId).success ||
    !idSchema.safeParse(id).success ||
    !tableSchema.safeParse(table).success ||
    !["delete", "restore", "lock", "unlock"].includes(action)
  ) {
    return { ok: false, error: "잘못된 요청이에요." };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_memory_item_state", {
    p_room_id: roomId,
    p_table: table,
    p_id: id,
    p_action: action,
  });
  if (error) {
    if (error.code !== "22023") console.error("[memory] 상태 바꾸기 실패", error);
    return { ok: false, error: messageOf(error, "바꾸지 못했어요. 잠시 뒤 다시 시도하세요.") };
  }
  return { ok: true };
}

export type MemoryNewsResult =
  { ok: true; latestOpId: number; news: MemoryNews; pending: boolean } | { ok: false };

/**
 * 새 기억 알림(M2-10): since 뒤의 자동 추출 기록을 센다. pending = 추출 작업이 대기·진행 중.
 * 화면은 답이 끝난 뒤 몇 초 간격으로 부르다가, 새 기록이 오거나 할 일이 없으면 멈춘다.
 * memory_ops·memory_jobs는 RLS가 내 방 것만 읽게 한다.
 */
export async function getMemoryNews(roomId: string, since: number): Promise<MemoryNewsResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success || !Number.isSafeInteger(since) || since < 0) {
    return { ok: false };
  }
  const supabase = await createClient();
  const [ops, jobs] = await Promise.all([
    supabase
      .from("memory_ops")
      .select("id, op, target_table, status")
      .eq("room_id", roomId)
      .eq("actor", "auto")
      .gt("id", since)
      .order("id")
      .limit(200),
    supabase
      .from("memory_jobs")
      .select("id")
      .eq("room_id", roomId)
      .eq("kind", "extract")
      .in("status", ["queued", "running"])
      .limit(1),
  ]);
  if (ops.error || jobs.error) return { ok: false };
  const rows = (ops.data ?? []) as {
    id: number;
    op: string;
    target_table: string;
    status: string;
  }[];
  const latest = rows.reduce((m, r) => Math.max(m, Number(r.id)), since);
  const list: MemoryNewsOp[] = rows.map((r) => ({
    op: r.op,
    table: r.target_table,
    status: r.status,
  }));
  return {
    ok: true,
    latestOpId: latest,
    news: countMemoryNews(list),
    pending: (jobs.data ?? []).length > 0,
  };
}

export type ForkRoomResult = { ok: true; roomId: string } | { ok: false; error: string };

/** 여기서 갈라 시작(M2-15): 그 메시지까지의 대화·기억을 새 방으로 복사한다. 원래 방은 그대로 */
export async function forkRoomAt(roomId: string, seq: number): Promise<ForkRoomResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success || !Number.isSafeInteger(seq) || seq < 1) {
    return { ok: false, error: "메시지를 찾을 수 없어요." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("fork_room", { p_room_id: roomId, p_seq: seq });
  if (error || typeof data !== "string") {
    console.error("[rooms] 갈라 시작 실패", error);
    if (error?.code === "P0002") return { ok: false, error: "메시지를 찾을 수 없어요." };
    return { ok: false, error: "새 방을 만들지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  return { ok: true, roomId: data };
}

const layoutSchema = z
  .record(
    z.uuid(),
    z
      .object({
        x: z.number().finite().min(-100000).max(100000),
        y: z.number().finite().min(-100000).max(100000),
      })
      .nullable(),
  )
  .refine((o) => Object.keys(o).length <= 300, "한 번에 300개까지예요");

/** 그래프(M2-9): 끌어 옮긴 노드 위치 저장. null = 자동 배치로 되돌림. 내용이 아니라 잠그지 않는다 */
export async function saveNodeLayout(
  roomId: string,
  layout: Record<string, { x: number; y: number } | null>,
): Promise<MemoryActionResult> {
  await requireProfile();
  const room = idSchema.safeParse(roomId);
  const parsed = layoutSchema.safeParse(layout);
  if (!room.success || !parsed.success) return { ok: false, error: "위치 값이 올바르지 않아요." };
  if (Object.keys(parsed.data).length === 0) return { ok: true };
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_node_layout", {
    p_room_id: room.data,
    p_layout: parsed.data,
  });
  if (error) return { ok: false, error: messageOf(error, "위치를 저장하지 못했어요.") };
  return { ok: true };
}
