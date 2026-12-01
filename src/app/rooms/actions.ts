"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { EditRuleError, editMessage, type EditedMessage } from "@/lib/chat/turn";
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

export type SavedReply = { content: string; aborted: boolean | null };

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
      .select("content")
      .eq("id", messageId)
      .eq("room_id", roomId)
      .maybeSingle(),
    supabase.from("generation_logs").select("finish_reason").eq("message_id", messageId).limit(1),
  ]);
  if (msg.error || !msg.data) return null;
  const reason = log.error ? null : ((log.data?.[0]?.finish_reason as string | null) ?? null);
  return {
    content: msg.data.content as string,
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
