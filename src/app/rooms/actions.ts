"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import {
  deleteMessage,
  EditRuleError,
  editMessage,
  rewindRoom,
  toggleLike,
  type EditedMessage,
} from "@/lib/chat/turn";
import { chatModelLabel, isChatModelId } from "@/lib/chat/models";
import { toReplyState, type ReplyState } from "@/lib/chat/reply-state";
import {
  parseUsedMemories,
  toPromptTrace,
  type GenerationLogRow,
  type PromptTrace,
  type UsedMemories,
} from "@/lib/chat/trace";
import { displayRoomTitle, normalizeRoomTitle } from "@/lib/rooms/fields";
import type { MemoryView } from "@/lib/memory/view";
import { readVariants, type RoomVariant } from "@/lib/rooms/queries";
import { createClient } from "@/lib/supabase/server";

export type StartRoomState = { error: string | null };

const idSchema = z.uuid();

/**
 * "대화 시작": DB 함수 start_room이 방·등장 캐릭터·인트로 메시지를 한 트랜잭션으로 만든다.
 * personaId가 비면(페르소나가 하나도 없을 때) DB가 기본 페르소나를 넣거나 null로 둔다(닉네임으로 대화).
 * 사용자 JWT로 부르므로 RLS(읽을 수 있는 작품, 내 페르소나)가 그대로 적용된다.
 */
export async function startRoom(
  _prev: StartRoomState,
  formData: FormData,
): Promise<StartRoomState> {
  await requireProfile();

  const storyId = idSchema.safeParse(formData.get("storyId"));
  if (!storyId.success) return { error: "잘못된 요청입니다." };
  const rawPersona = formData.get("personaId");
  let personaId: string | null = null;
  if (typeof rawPersona === "string" && rawPersona !== "") {
    const parsed = idSchema.safeParse(rawPersona);
    if (!parsed.success) return { error: "잘못된 요청입니다." };
    personaId = parsed.data;
  }

  const supabase = await createClient();
  const { data, error } = await supabase.rpc("start_room", {
    p_story_id: storyId.data,
    p_persona_id: personaId,
  });
  if (error || typeof data !== "string") {
    console.error("[rooms] 대화 시작 실패", error);
    if (error?.code === "P0002") return { error: "작품을 찾을 수 없어요." };
    if (error?.code === "42501") return { error: "이 페르소나로는 시작할 수 없어요." };
    return { error: "대화를 시작하지 못했어요. 잠시 뒤 다시 시도하세요." };
  }

  redirect(`/rooms/${data}`);
}

export type SavedReply = { content: string; state: ReplyState | null; aborted: boolean | null };

/**
 * 중단한 답장이 실제로 어떻게 저장됐는지 (M1-7, M1-5 검수에서 미룬 문제).
 * 답이 빨리 끝나면 중단 요청이 서버 생성보다 늦게 도착해, 화면엔 "중단됨"인데 DB엔 전체 답이 남는다.
 * 화면이 중단 뒤 잠시 기다렸다가 이것으로 저장된 글과 끝난 이유(generation_logs.finish_reason)를 읽어 맞춘다.
 * aborted: 로그가 아직 없으면 null. 사용자 JWT로 읽으므로 내 방 메시지·로그만 보인다(RLS).
 */
export async function getSavedReply(roomId: string, messageId: string): Promise<SavedReply | null> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success || !idSchema.safeParse(messageId).success) return null;

  const supabase = await createClient();
  const [msg, log] = await Promise.all([
    supabase
      .from("messages")
      .select("content, reply_state")
      .eq("id", messageId)
      .eq("room_id", roomId)
      .maybeSingle(),
    supabase.from("generation_logs").select("finish_reason").eq("message_id", messageId).limit(1),
  ]);
  if (msg.error || !msg.data) return null;
  const reason = log.error ? null : ((log.data?.[0]?.finish_reason as string | null) ?? null);
  return {
    content: msg.data.content as string,
    state: toReplyState(msg.data.reply_state),
    aborted: reason === null ? null : reason === "aborted",
  };
}

export type EditMessageResult = { ok: true; message: EditedMessage } | { ok: false; error: string };

/**
 * 메시지 수정 (M1-8, F-CH-3). 명세 §9의 `PATCH /rooms/:id/messages/:msgId`를 서버 액션으로 만들었다.
 * 규칙(활성 메시지만, 빈 글·글자 수, edited_at)은 DB 함수 edit_message가 지키고, 사용자 JWT로 부르므로 RLS가 적용된다.
 */
export async function editRoomMessage(
  roomId: string,
  messageId: string,
  content: string,
): Promise<EditMessageResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success || !idSchema.safeParse(messageId).success) {
    return { ok: false, error: "메시지를 찾을 수 없어요." };
  }
  if (typeof content !== "string") return { ok: false, error: "내용을 입력하세요." };

  const supabase = await createClient();
  try {
    return { ok: true, message: await editMessage(supabase, roomId, messageId, content) };
  } catch (error) {
    if (error instanceof EditRuleError) return { ok: false, error: error.message };
    console.error("[rooms] 메시지 수정 실패", error);
    return { ok: false, error: "고치지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
}

export type DeleteMessageResult =
  | {
      ok: true;
      /** 같은 seq에 남은 후보 중 대신 선택된 것. null이면 그 seq가 대화에서 빠졌다 */
      selected: { id: string; variant: number; content: string } | null;
      /** 지운 뒤 마지막이 모델이 만든 캐릭터 답이면 그 후보 전체(스와이프용), 아니면 null */
      lastVariants: LastReplyVariants;
    }
  | { ok: false; error: string };

/**
 * 메시지 삭제 (M1-8 검수에서 추가). 지금 보이는 답(후보) 하나만 소프트 삭제한다(DB 함수 delete_message).
 * 다시 생성 10개를 다 쓴 뒤에도 몇 개를 지우고 다시 생성할 수 있게 하려는 것(사용자 검수).
 * 같은 seq에 후보가 남으면 그중 하나가 대신 선택되고, 마지막 답의 후보 목록도 새로 돌려준다.
 */
export async function deleteRoomMessage(
  roomId: string,
  messageId: string,
): Promise<DeleteMessageResult> {
  const { user } = await requireProfile();
  if (!idSchema.safeParse(roomId).success || !idSchema.safeParse(messageId).success) {
    return { ok: false, error: "메시지를 찾을 수 없어요." };
  }

  const supabase = await createClient();
  let deleted: Awaited<ReturnType<typeof deleteMessage>>;
  try {
    deleted = await deleteMessage(supabase, roomId, messageId);
  } catch (error) {
    if (error instanceof EditRuleError) return { ok: false, error: error.message };
    console.error("[rooms] 메시지 삭제 실패", error);
    return { ok: false, error: "지우지 못했어요. 잠시 뒤 다시 시도하세요." };
  }

  return {
    ok: true,
    selected: deleted.selected,
    lastVariants: await readLastReplyVariants(supabase, user.id, roomId),
  };
}

type ServerClient = Awaited<ReturnType<typeof createClient>>;
export type LastReplyVariants = { seq: number; variants: RoomVariant[] } | null;

/**
 * 지금 마지막 메시지가 모델이 만든 캐릭터 답이면 그 후보 전체(스와이프용), 아니면 null.
 * 지우기·되감기로 마지막 메시지가 바뀌면 다시 생성·넘기기가 그 답으로 옮겨 가는데, 화면은 그 후보를 모른다.
 * 읽기에 실패해도 지우기·되감기는 이미 끝났으므로 null(화면은 보이는 답 하나로, 새로고침하면 맞춰진다).
 */
async function readLastReplyVariants(
  supabase: ServerClient,
  userId: string,
  roomId: string,
): Promise<LastReplyVariants> {
  try {
    const [{ data: room }, { data: last }] = await Promise.all([
      supabase
        .from("rooms")
        .select("intro_last_seq")
        .eq("id", roomId)
        .eq("owner_id", userId)
        .maybeSingle(),
      supabase
        .from("messages")
        .select("seq, role")
        .eq("room_id", roomId)
        .eq("is_selected", true)
        .is("deleted_at", null)
        .order("seq", { ascending: false })
        .limit(1)
        .maybeSingle(),
    ]);
    const seq = last ? Number(last.seq) : null;
    if (seq === null || last?.role !== "character" || seq <= Number(room?.intro_last_seq ?? 0)) {
      return null;
    }
    return { seq, variants: await readVariants(supabase, roomId, seq) };
  } catch (error) {
    console.warn("[rooms] 마지막 답 후보 읽기 실패", error);
    return null;
  }
}

export type RewindResult =
  { ok: true; removed: number; lastVariants: LastReplyVariants } | { ok: false; error: string };

/**
 * 되감기 (M1-9, F-CH-4): 그 seq 뒤의 메시지(재생성 후보 포함)를 소프트 삭제한다(DB 함수 rewind_room).
 * 명세 §9의 `POST /rooms/:id/rewind`를 서버 액션으로 만들었다(M1-8 수정·삭제와 같이).
 * 기억 무효화(§6.5)는 M2-8에서 더한다.
 */
export async function rewindRoomTo(roomId: string, seq: number): Promise<RewindResult> {
  const { user } = await requireProfile();
  if (!idSchema.safeParse(roomId).success || !Number.isSafeInteger(seq) || seq < 1) {
    return { ok: false, error: "메시지를 찾을 수 없어요." };
  }

  const supabase = await createClient();
  let removed: number;
  try {
    removed = await rewindRoom(supabase, roomId, seq);
  } catch (error) {
    if (error instanceof EditRuleError) return { ok: false, error: error.message };
    console.error("[rooms] 되감기 실패", error);
    return { ok: false, error: "되감지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  return {
    ok: true,
    removed,
    lastVariants: await readLastReplyVariants(supabase, user.id, roomId),
  };
}

export type RenameRoomResult =
  { ok: true; title: string; customTitle: string | null } | { ok: false; error: string };

/**
 * 채팅방 이름 바꾸기(M1-11, F-CH-8). 비우면 null → 작품 제목으로 보인다.
 * 사용자 JWT로 고치므로 RLS(rooms_update: 내 방만)와 DB의 길이 제한(rooms_title_len)이 함께 걸린다.
 * 이름만 바꿔서는 목록 순서(last_message_at)가 바뀌지 않는다.
 */
export async function renameRoom(roomId: string, rawTitle: unknown): Promise<RenameRoomResult> {
  const { user } = await requireProfile();
  if (!idSchema.safeParse(roomId).success) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  const parsed = normalizeRoomTitle(rawTitle);
  if (!parsed.ok) return parsed;

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rooms")
    .update({ title: parsed.title })
    .eq("id", roomId)
    .eq("owner_id", user.id)
    .select("id, title, stories(title)")
    .overrideTypes<
      { id: string; title: string | null; stories: { title: string } | null }[],
      { merge: false }
    >();
  if (error) {
    console.error("[rooms] 이름 바꾸기 실패", error);
    return { ok: false, error: "이름을 바꾸지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  const row = data?.[0];
  if (!row) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  return {
    ok: true,
    title: displayRoomTitle(row.title, row.stories?.title ?? null),
    customTitle: row.title,
  };
}

export type SetRoomModelResult = { ok: true; label: string } | { ok: false; error: string };

/**
 * 채팅방 모델 바꾸기(M1-15). 허용 목록(`CHAT_MODELS`) 밖의 값은 서버가 먼저 거절하고, DB check 제약
 * (`rooms_chat_model_allowed`)이 한 번 더 막는다. 사용자 JWT로 고치므로 RLS(rooms_update: 내 방만)가 걸린다.
 * 대화 도중에 바꿔도 된다: 생성 API가 매 턴 방에서 모델을 읽으므로 다음 답(다시 생성 포함)부터 바뀐다.
 * 모델만 바꿔서는 목록 순서(last_message_at)가 바뀌지 않는다.
 */
export async function setRoomChatModel(
  roomId: string,
  rawModel: unknown,
): Promise<SetRoomModelResult> {
  const { user } = await requireProfile();
  if (!idSchema.safeParse(roomId).success) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  if (!isChatModelId(rawModel)) return { ok: false, error: "고를 수 없는 모델이에요." };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rooms")
    .update({ chat_model: rawModel })
    .eq("id", roomId)
    .eq("owner_id", user.id)
    .select("id");
  if (error) {
    console.error("[rooms] 모델 바꾸기 실패", error);
    return { ok: false, error: "모델을 바꾸지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  if (!data?.length) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  return { ok: true, label: chatModelLabel(rawModel) };
}

export type SetSceneResult = { ok: true; present: string[] } | { ok: false; error: string };

/**
 * 장면 참여자 넣고 빼기(M3-4). DB 함수 set_in_scene이 내 방인지·마지막 한 명은 빼지 않는지 확인한다.
 * 다음 메시지부터 present_character_ids와 화자 후보에 반영된다(이미 오간 메시지는 그대로).
 */
export async function setRoomScene(
  roomId: string,
  characterId: string,
  inScene: boolean,
): Promise<SetSceneResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success || !idSchema.safeParse(characterId).success) {
    return { ok: false, error: "채팅방을 찾을 수 없어요." };
  }
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("set_in_scene", {
    p_room_id: roomId,
    p_character_id: characterId,
    p_in_scene: inScene === true,
  });
  if (error) {
    if (error.code === "23514")
      return { ok: false, error: "장면에는 캐릭터가 한 명 이상 있어야 해요." };
    if (error.code === "P0002") return { ok: false, error: "채팅방을 찾을 수 없어요." };
    console.error("[rooms] 장면 참여자 바꾸기 실패", error);
    return { ok: false, error: "바꾸지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  return { ok: true, present: (data ?? []) as string[] };
}

export type SetAutoContinueResult = { ok: true; value: number } | { ok: false; error: string };

/** 이어 말하기 횟수(M3-3, 0~3). DB check(rooms_auto_continue_range)가 한 번 더 막는다 */
export async function setRoomAutoContinue(
  roomId: string,
  raw: unknown,
): Promise<SetAutoContinueResult> {
  const { user } = await requireProfile();
  if (!idSchema.safeParse(roomId).success) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  const value = z.number().int().min(0).max(3).safeParse(raw);
  if (!value.success) return { ok: false, error: "0~3 사이로 골라 주세요." };
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rooms")
    .update({ auto_continue: value.data })
    .eq("id", roomId)
    .eq("owner_id", user.id)
    .select("id");
  if (error) {
    console.error("[rooms] 이어 말하기 바꾸기 실패", error);
    return { ok: false, error: "바꾸지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  if (!data?.length) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  return { ok: true, value: value.data };
}

export type DeleteRoomResult = { ok: true } | { ok: false; error: string };

/**
 * 채팅방 지우기(M1-11, F-CH-8). 메시지·기억 등 방에 딸린 것은 DB가 함께 지운다(on delete cascade).
 * 사용량 기록(generation_logs)은 남고 프롬프트 본문만 비워진다(마이그레이션 `20261201000006_room_list.sql`) —
 * 방을 지워 오늘 토큰 한도를 되돌리지 못하게.
 */
export async function deleteRoom(roomId: string): Promise<DeleteRoomResult> {
  const { user } = await requireProfile();
  if (!idSchema.safeParse(roomId).success) return { ok: false, error: "채팅방을 찾을 수 없어요." };

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rooms")
    .delete()
    .eq("id", roomId)
    .eq("owner_id", user.id)
    .select("id");
  if (error) {
    console.error("[rooms] 지우기 실패", error);
    return { ok: false, error: "지우지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  if (!data?.length) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  return { ok: true };
}

export type PromptTraceResult =
  { ok: true; trace: PromptTrace; used: UsedMemories | null } | { ok: false; error: string };

const TRACE_COLUMNS =
  "model, prompt, input_tokens, output_tokens, cached_tokens, ttft_ms, total_ms, finish_reason, error, created_at, injected_memory_ids, injected_edge_ids, injected_memory_cues";

/**
 * 프롬프트 검사기 (M1-10, F-AD-2): 이 답을 만들 때 모델에 실제로 보낸 프롬프트 전체와 토큰·지연.
 * 명세 §9의 `GET /rooms/:id/messages/:msgId/trace`를 서버 액션으로 만들었다(M1-8 수정·삭제와 같이).
 * 사용자 JWT로 읽으므로 RLS가 내 방의 메시지·로그만 보여 준다(남의 방이면 "찾을 수 없음").
 * 한 답에 로그는 하나지만, 혹시 여럿이면 가장 최근 채팅 호출을 보여 준다.
 * 이번 답에 쓰인 기억·관계(M2-11): 로그의 injected_*_ids를 DB 함수 `memory_items`로 지금 내용·상태와 함께 읽는다.
 * 못 읽어도 프롬프트는 보여 준다(used: null).
 */
export async function getPromptTrace(
  roomId: string,
  messageId: string,
): Promise<PromptTraceResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success || !idSchema.safeParse(messageId).success) {
    return { ok: false, error: "메시지를 찾을 수 없어요." };
  }

  const supabase = await createClient();
  const [msg, log] = await Promise.all([
    supabase.from("messages").select("id").eq("id", messageId).eq("room_id", roomId).maybeSingle(),
    supabase
      .from("generation_logs")
      .select(TRACE_COLUMNS)
      .eq("message_id", messageId)
      .eq("room_id", roomId)
      .eq("purpose", "chat")
      .order("created_at", { ascending: false })
      .limit(1),
  ]);
  if (msg.error || log.error) {
    console.error("[rooms] 프롬프트 기록 읽기 실패", msg.error ?? log.error);
    return { ok: false, error: "기록을 읽지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  if (!msg.data) return { ok: false, error: "메시지를 찾을 수 없어요." };
  const row = log.data?.[0] as GenerationLogRow | undefined;
  if (!row) {
    return {
      ok: false,
      error: "이 메시지의 프롬프트 기록이 없어요. 방금 받은 답이면 잠시 뒤 다시 열어 보세요.",
    };
  }
  const trace = toPromptTrace(row);
  let used: UsedMemories | null = { memories: [], edges: [] };
  if (trace.injectedMemoryIds.length || trace.injectedEdgeIds.length) {
    const items = await supabase.rpc("memory_items", {
      p_room_id: roomId,
      p_memory_ids: trace.injectedMemoryIds,
      p_edge_ids: trace.injectedEdgeIds,
    });
    if (items.error) console.error("[rooms] 쓰인 기억 읽기 실패", items.error);
    used = items.error ? null : parseUsedMemories(items.data);
  }
  return { ok: true, trace, used };
}

export type ToggleLikeResult = { ok: true; liked: boolean } | { ok: false; error: string };

/**
 * 답 좋아요 누르기·취소(M1-18). DB 함수 toggle_like가 모델이 만든 캐릭터 답(인트로 제외)인지 확인하고,
 * 좋아요한 답의 특성(`style`)·그 자리 후보들을 반응 기록에 남긴다. 다음 답부터 바로 반영된다(선호는 매번 기록에서 계산).
 */
export async function toggleRoomLike(roomId: string, messageId: string): Promise<ToggleLikeResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success || !idSchema.safeParse(messageId).success) {
    return { ok: false, error: "답을 찾을 수 없어요." };
  }
  const supabase = await createClient();
  try {
    return { ok: true, ...(await toggleLike(supabase, roomId, messageId)) };
  } catch (error) {
    if (error instanceof EditRuleError) return { ok: false, error: error.message };
    console.error("[rooms] 좋아요 실패", error);
    return { ok: false, error: "좋아요를 저장하지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
}

export type RoomMemoryResult = { ok: true; view: MemoryView } | { ok: false; error: string };

/**
 * 기억 표(M2 묶음 C1, 묶음 A "기억 보기"에서 시작): 이 방의 인물·관계(호감도)·기억(지운·대체된 것 포함)·추출 상태.
 * since를 주면 그 기록 번호 뒤에 자동 추출이 만든·바꾼 항목 id(highlightIds)도 함께(새 기억 알림 → 강조, M2-10).
 * DB 함수 room_memory_view(security invoker)라 RLS가 내 방만 보여 준다(남의 방이면 null → 찾을 수 없음).
 */
export async function getRoomMemory(roomId: string, since?: number): Promise<RoomMemoryResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  const p_since =
    typeof since === "number" && Number.isSafeInteger(since) && since >= 0 ? since : null;
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("room_memory_view", { p_room_id: roomId, p_since });
  if (error) {
    console.error("[rooms] 기억 읽기 실패", error);
    return { ok: false, error: "기억을 읽지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  if (!data) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  return { ok: true, view: data as MemoryView };
}

export type SummaryActionResult = { ok: true } | { ok: false; error: string };

const SUMMARY_MAX = 800;

/**
 * 줄거리 고치기(M2-4): 고치면 잠긴다 — 잠긴 동안 자동 요약은 돌지 않는다(명세 §6.6, C1 검수에서 제안 없앰).
 * DB 함수 set_room_summary(security invoker, 내 방만).
 */
export async function saveRoomSummary(roomId: string, text: string): Promise<SummaryActionResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  const value = String(text ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if ([...value].length > SUMMARY_MAX) {
    return { ok: false, error: `줄거리는 ${SUMMARY_MAX.toLocaleString()}자까지예요.` };
  }
  const supabase = await createClient();
  const { error } = await supabase.rpc("set_room_summary", { p_room_id: roomId, p_text: value });
  if (error) {
    console.error("[rooms] 줄거리 저장 실패", error);
    return { ok: false, error: "줄거리를 저장하지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  return { ok: true };
}

/**
 * 줄거리 잠금 풀기: 다음 요약부터 AI가 고친 줄거리에 이어 쓴다.
 * (DB 함수는 묶음 B의 `summary_proposal`이 있으면 그것으로 바꾸지만, 이제 앱이 제안을 쓰지 않아 늘 비어 있다)
 */
export async function unlockRoomSummary(roomId: string): Promise<SummaryActionResult> {
  await requireProfile();
  if (!idSchema.safeParse(roomId).success) return { ok: false, error: "채팅방을 찾을 수 없어요." };
  const supabase = await createClient();
  const { error } = await supabase.rpc("unlock_room_summary", { p_room_id: roomId });
  if (error) {
    console.error("[rooms] 줄거리 잠금 풀기 실패", error);
    return { ok: false, error: "잠금을 풀지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  return { ok: true };
}
