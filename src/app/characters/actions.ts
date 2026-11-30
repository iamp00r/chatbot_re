"use server";

import { randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import {
  AVATAR_BUCKET,
  avatarObjectPath,
  avatarPathFromUrl,
  checkAvatarFile,
  isAvatarType,
} from "@/lib/characters/avatar";
import {
  readCharacterForm,
  toCharacterRow,
  validateCharacter,
  type FieldErrors,
} from "@/lib/characters/fields";
import { createClient } from "@/lib/supabase/server";
import { requireSupabaseEnv } from "@/lib/supabase/env";

export type CharacterFormState = { error: string | null; fieldErrors: FieldErrors };

const idSchema = z.uuid();
const LIST_PATH = "/characters";

/**
 * 캐릭터 생성·수정(폼의 hidden `id`가 있으면 수정).
 * 서버 액션은 누구나 직접 부를 수 있는 공개 엔드포인트라 로그인·입력·소유권을 여기서 다시 확인한다.
 * 쓰기는 사용자 JWT 클라이언트로 하므로 RLS(owner_id = auth.uid())가 최종 방어선이다.
 */
export async function saveCharacter(
  _prev: CharacterFormState,
  formData: FormData,
): Promise<CharacterFormState> {
  const { user } = await requireProfile();

  const rawId = formData.get("id");
  const id = typeof rawId === "string" && rawId !== "" ? rawId : null;
  if (id !== null && !idSchema.safeParse(id).success) {
    return { error: "잘못된 요청입니다.", fieldErrors: {} };
  }

  const validated = validateCharacter(readCharacterForm(formData));
  if (!validated.ok) {
    return { error: "입력 내용을 확인하세요.", fieldErrors: validated.errors };
  }

  const avatar = formData.get("avatar");
  const avatarFile = avatar instanceof File && avatar.size > 0 ? avatar : null;
  if (avatarFile) {
    const problem = checkAvatarFile(avatarFile);
    if (problem) return { error: "입력 내용을 확인하세요.", fieldErrors: { avatar: problem } };
  }
  const removeAvatar = formData.get("removeAvatar") === "1";

  const supabase = await createClient();
  const { url: supabaseUrl } = requireSupabaseEnv();

  // 수정이면 현재 행(옛 아바타 주소)을 먼저 읽는다. 남의 것이면 RLS 때문에 보이지 않는다.
  let previousAvatarUrl: string | null = null;
  if (id) {
    const { data, error } = await supabase
      .from("characters")
      .select("avatar_url")
      .eq("id", id)
      .eq("owner_id", user.id)
      .maybeSingle();
    if (error) {
      console.error("[characters] 읽기 실패", error);
      return { error: "저장하지 못했습니다. 잠시 뒤 다시 시도하세요.", fieldErrors: {} };
    }
    if (!data) return { error: "캐릭터를 찾을 수 없습니다.", fieldErrors: {} };
    previousAvatarUrl = data.avatar_url;
  }

  // 새 아바타를 먼저 올린다(행 저장이 실패하면 지운다).
  let uploadedPath: string | null = null;
  let avatarUrl: string | null | undefined = undefined; // undefined = 바꾸지 않음
  if (avatarFile && isAvatarType(avatarFile.type)) {
    uploadedPath = avatarObjectPath(user.id, randomUUID(), avatarFile.type);
    const { error } = await supabase.storage
      .from(AVATAR_BUCKET)
      .upload(uploadedPath, avatarFile, { contentType: avatarFile.type, upsert: false });
    if (error) {
      console.error("[characters] 아바타 업로드 실패", error);
      return {
        error: "이미지를 올리지 못했습니다.",
        fieldErrors: { avatar: "이미지를 올리지 못했습니다. 잠시 뒤 다시 시도하세요." },
      };
    }
    avatarUrl = supabase.storage.from(AVATAR_BUCKET).getPublicUrl(uploadedPath).data.publicUrl;
  } else if (removeAvatar) {
    avatarUrl = null;
  }

  const row = {
    ...toCharacterRow(validated.data),
    ...(avatarUrl !== undefined ? { avatar_url: avatarUrl } : {}),
  };

  const { error } = id
    ? await supabase.from("characters").update(row).eq("id", id).eq("owner_id", user.id)
    : await supabase.from("characters").insert({ ...row, owner_id: user.id });

  if (error) {
    console.error("[characters] 저장 실패", error);
    if (uploadedPath) await removeAvatarObject(uploadedPath);
    // 23514: check 위반(예시 대화 2,000자 DB 제약) — 앞의 검증을 우회한 경우에만 생긴다
    if (error.code === "23514") {
      return { error: "입력 내용을 확인하세요.", fieldErrors: {} };
    }
    return { error: "저장하지 못했습니다. 잠시 뒤 다시 시도하세요.", fieldErrors: {} };
  }

  // 아바타를 바꾸거나 지웠으면 옛 파일을 정리한다(실패해도 저장은 끝난 것이라 무시).
  if (avatarUrl !== undefined) {
    const oldPath = avatarPathFromUrl(previousAvatarUrl, supabaseUrl, user.id);
    if (oldPath) await removeAvatarObject(oldPath);
  }

  // layout: 목록과 그 아래(수정 화면)까지 클라이언트 캐시를 비운다
  revalidatePath(LIST_PATH, "layout");
  redirect(LIST_PATH);
}

/** 캐릭터 삭제. 이 캐릭터가 들어간 작품의 등장인물 목록에서도 빠진다(story_characters cascade). */
export async function deleteCharacter(formData: FormData): Promise<void> {
  const { user } = await requireProfile();
  const parsed = idSchema.safeParse(formData.get("id"));
  if (!parsed.success) redirect(LIST_PATH);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("characters")
    .delete()
    .eq("id", parsed.data)
    .eq("owner_id", user.id)
    .select("avatar_url");
  if (error) {
    console.error("[characters] 삭제 실패", error);
    throw new Error("캐릭터를 지우지 못했습니다.");
  }

  const { url: supabaseUrl } = requireSupabaseEnv();
  const oldPath = avatarPathFromUrl(data?.[0]?.avatar_url, supabaseUrl, user.id);
  if (oldPath) await removeAvatarObject(oldPath);

  // layout: 목록과 그 아래(수정 화면)까지 클라이언트 캐시를 비운다
  revalidatePath(LIST_PATH, "layout");
  redirect(LIST_PATH);
}

async function removeAvatarObject(path: string) {
  const supabase = await createClient();
  const { error } = await supabase.storage.from(AVATAR_BUCKET).remove([path]);
  if (error) console.warn("[characters] 옛 아바타 삭제 실패(무시)", error);
}
