"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import {
  readStoryForm,
  toStoryCharacterRows,
  toStoryRow,
  validateStory,
  type StoryFieldErrors,
} from "@/lib/stories/fields";
import { createClient } from "@/lib/supabase/server";

export type StoryFormState = { error: string | null; fieldErrors: StoryFieldErrors };

const idSchema = z.uuid();
const LIST_PATH = "/stories";
const SAVE_FAILED = "저장하지 못했습니다. 잠시 뒤 다시 시도하세요.";

/**
 * 작품 생성·수정(폼의 hidden `id`가 있으면 수정). 등장 캐릭터는 1~4명(M3-1, story_characters 한 명당 한 행, 순서 = position).
 * 서버 액션은 누구나 직접 부를 수 있으므로 로그인·입력·소유권을 여기서 다시 확인한다.
 * 쓰기는 사용자 JWT 클라이언트라 RLS(작품 소유 + 쓸 수 있는 캐릭터)가 최종 방어선이다.
 *
 * stories와 story_characters를 따로 쓰므로(PostgREST는 요청 하나가 트랜잭션 하나) 중간에 실패하면 되돌린다:
 * 새 작품이면 만든 작품을 지우고, 수정이면 새 캐릭터 행을 먼저 넣은(upsert) 뒤 빠진 행을 지워 "등장 캐릭터 0명"이 되지 않게 한다.
 * 이미 만든 채팅방의 참여자(room_participants)는 바뀌지 않는다 — 새 방부터 새 등장 캐릭터로 시작한다.
 */
export async function saveStory(
  _prev: StoryFormState,
  formData: FormData,
): Promise<StoryFormState> {
  const { user } = await requireProfile();

  const rawId = formData.get("id");
  const id = typeof rawId === "string" && rawId !== "" ? rawId : null;
  if (id !== null && !idSchema.safeParse(id).success) {
    return { error: "잘못된 요청입니다.", fieldErrors: {} };
  }

  const validated = validateStory(readStoryForm(formData));
  if (!validated.ok) {
    return { error: "입력 내용을 확인하세요.", fieldErrors: validated.errors };
  }
  const input = validated.data;
  const supabase = await createClient();

  // 등장 캐릭터는 내 캐릭터여야 한다(화면도 내 캐릭터만 보여 준다). RLS는 공개 캐릭터도 허용하지만 MVP 화면 기준으로 좁힌다.
  const castIds = input.cast.map((c) => c.characterId);
  const { data: owned, error: charError } = await supabase
    .from("characters")
    .select("id")
    .in("id", castIds)
    .eq("owner_id", user.id);
  if (charError) {
    console.error("[stories] 캐릭터 확인 실패", charError);
    return { error: SAVE_FAILED, fieldErrors: {} };
  }
  if ((owned ?? []).length !== castIds.length) {
    return {
      error: "입력 내용을 확인하세요.",
      fieldErrors: { cast: "고른 캐릭터를 찾을 수 없어요. 다시 골라 주세요." },
    };
  }

  const row = toStoryRow(input);
  let storyId: string;

  if (id) {
    const { data: updated, error } = await supabase
      .from("stories")
      .update(row)
      .eq("id", id)
      .eq("owner_id", user.id)
      .select("id");
    if (error) return failed(error);
    if (!updated || updated.length === 0)
      return { error: "작품을 찾을 수 없습니다.", fieldErrors: {} };
    storyId = id;

    const { error: linkError } = await supabase
      .from("story_characters")
      // 있던 캐릭터는 순서·관계만 고친다(merge). 새로 고른 캐릭터는 새 행
      .upsert(toStoryCharacterRows(storyId, input), { onConflict: "story_id,character_id" });
    if (linkError) return failed(linkError);
    const { error: unlinkError } = await supabase
      .from("story_characters")
      .delete()
      .eq("story_id", storyId)
      .not("character_id", "in", `(${castIds.join(",")})`);
    if (unlinkError) return failed(unlinkError);
  } else {
    const { data: created, error } = await supabase
      .from("stories")
      .insert({ ...row, owner_id: user.id })
      .select("id")
      .single();
    if (error || !created) return failed(error);
    storyId = created.id;

    const { error: linkError } = await supabase
      .from("story_characters")
      .insert(toStoryCharacterRows(storyId, input));
    if (linkError) {
      const { error: undoError } = await supabase.from("stories").delete().eq("id", storyId);
      if (undoError) console.error("[stories] 되돌리기 실패", undoError);
      return failed(linkError);
    }
  }

  revalidatePath(LIST_PATH, "layout");
  redirect(`${LIST_PATH}/${storyId}`);
}

function failed(error: { code?: string } | null): StoryFormState {
  console.error("[stories] 저장 실패", error);
  // 23514: check 위반(글자 수 DB 제약) — 앞의 검증을 우회한 경우에만 생긴다
  if (error?.code === "23514") return { error: "입력 내용을 확인하세요.", fieldErrors: {} };
  return { error: SAVE_FAILED, fieldErrors: {} };
}

/** 작품 삭제. 등장 캐릭터 연결(story_characters)과 이 작품의 채팅방도 함께 지워진다(cascade). 캐릭터는 남는다. */
export async function deleteStory(formData: FormData): Promise<void> {
  const { user } = await requireProfile();
  const parsed = idSchema.safeParse(formData.get("id"));
  if (!parsed.success) redirect(LIST_PATH);

  const supabase = await createClient();
  const { error } = await supabase
    .from("stories")
    .delete()
    .eq("id", parsed.data)
    .eq("owner_id", user.id);
  if (error) {
    console.error("[stories] 삭제 실패", error);
    throw new Error("작품을 지우지 못했습니다.");
  }

  revalidatePath(LIST_PATH, "layout");
  redirect(LIST_PATH);
}
