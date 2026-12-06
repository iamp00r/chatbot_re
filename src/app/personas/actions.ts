"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { avatarPathFromUrl } from "@/lib/characters/avatar";
import { readAvatarInput, removeAvatarObject, uploadAvatar } from "@/lib/characters/avatar-storage";
import {
  readPersonaForm,
  toPersonaRow,
  validatePersona,
  type PersonaFieldErrors,
} from "@/lib/personas/fields";
import { requireSupabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

export type PersonaFormState = {
  error: string | null;
  fieldErrors: PersonaFieldErrors;
  /** 폼에 `stay`를 보냈을 때(채팅방 안 대화 상자) 저장한 페르소나 id — 목록으로 옮겨 가지 않는다 */
  savedId?: string;
};

const idSchema = z.uuid();
const LIST_PATH = "/personas";

/**
 * 페르소나 생성·수정(폼의 hidden `id`가 있으면 수정).
 * 서버 액션은 누구나 직접 부를 수 있는 공개 엔드포인트라 로그인·입력을 여기서 다시 확인하고,
 * 쓰기는 사용자 JWT 클라이언트로 해서 RLS(owner_id = auth.uid())가 최종 방어선이 된다.
 * 기본 페르소나의 "하나만" 규칙은 DB 트리거가 지킨다(`personas_before_write`).
 * `stay`가 있으면(채팅방 안 대화 상자) 목록으로 옮겨 가지 않고 저장한 id를 돌려준다.
 * 사진(M1-6)은 캐릭터 아바타와 같은 방식: 새 사진을 먼저 올리고, 행 저장이 실패하면 지우고, 성공하면 옛 사진을 지운다.
 */
export async function savePersona(
  _prev: PersonaFormState,
  formData: FormData,
): Promise<PersonaFormState> {
  const { user } = await requireProfile();

  const rawId = formData.get("id");
  const id = typeof rawId === "string" && rawId !== "" ? rawId : null;
  if (id !== null && !idSchema.safeParse(id).success) {
    return { error: "잘못된 요청입니다.", fieldErrors: {} };
  }

  const validated = validatePersona(readPersonaForm(formData));
  if (!validated.ok) {
    return { error: "입력 내용을 확인하세요.", fieldErrors: validated.errors };
  }

  const avatarInput = readAvatarInput(formData);
  if (avatarInput.problem) {
    return { error: "입력 내용을 확인하세요.", fieldErrors: { avatar: avatarInput.problem } };
  }

  const supabase = await createClient();
  const { url: supabaseUrl } = requireSupabaseEnv();

  // 수정이면 옛 사진 주소를 먼저 읽는다(남의 것이면 RLS 때문에 보이지 않는다)
  let previousAvatarUrl: string | null = null;
  if (id) {
    const { data, error } = await supabase
      .from("personas")
      .select("avatar_url")
      .eq("id", id)
      .eq("owner_id", user.id)
      .maybeSingle();
    if (error) {
      console.error("[personas] 읽기 실패", error);
      return { error: "저장하지 못했습니다. 잠시 뒤 다시 시도하세요.", fieldErrors: {} };
    }
    if (!data) return { error: "페르소나를 찾을 수 없습니다.", fieldErrors: {} };
    previousAvatarUrl = data.avatar_url;
  }

  let uploadedPath: string | null = null;
  let avatarUrl: string | null | undefined = undefined; // undefined = 바꾸지 않음
  if (avatarInput.file) {
    const uploaded = await uploadAvatar(supabase, user.id, avatarInput.file, "personas");
    if (!uploaded) {
      return {
        error: "이미지를 올리지 못했습니다.",
        fieldErrors: { avatar: "이미지를 올리지 못했습니다. 잠시 뒤 다시 시도하세요." },
      };
    }
    uploadedPath = uploaded.path;
    avatarUrl = uploaded.url;
  } else if (avatarInput.remove) {
    avatarUrl = null;
  }

  const row = {
    ...toPersonaRow(validated.data),
    ...(avatarUrl !== undefined ? { avatar_url: avatarUrl } : {}),
  };
  const { data, error } = id
    ? await supabase.from("personas").update(row).eq("id", id).eq("owner_id", user.id).select("id")
    : await supabase
        .from("personas")
        .insert({ ...row, owner_id: user.id })
        .select("id");

  if (error) {
    console.error("[personas] 저장 실패", error);
    if (uploadedPath) await removeAvatarObject(uploadedPath, "personas");
    // 23514: check 위반(글자 수 DB 제약) — 앞의 검증을 우회한 경우에만 생긴다
    if (error.code === "23514") return { error: "입력 내용을 확인하세요.", fieldErrors: {} };
    return { error: "저장하지 못했습니다. 잠시 뒤 다시 시도하세요.", fieldErrors: {} };
  }
  if (id && (data ?? []).length === 0) {
    if (uploadedPath) await removeAvatarObject(uploadedPath, "personas");
    return { error: "페르소나를 찾을 수 없습니다.", fieldErrors: {} };
  }

  // 사진을 바꾸거나 지웠으면 옛 파일을 정리한다(실패해도 저장은 끝난 것이라 무시)
  if (avatarUrl !== undefined) {
    const oldPath = avatarPathFromUrl(previousAvatarUrl, supabaseUrl, user.id);
    if (oldPath) await removeAvatarObject(oldPath, "personas");
  }

  revalidatePath(LIST_PATH, "layout");
  if (formData.get("stay") === "1") {
    return { error: null, fieldErrors: {}, savedId: (data ?? [])[0]?.id as string | undefined };
  }
  redirect(LIST_PATH);
}

/** 목록에서 "기본으로" 누르기. 옛 기본은 DB 트리거가 내린다. */
export async function setDefaultPersona(formData: FormData): Promise<void> {
  const { user } = await requireProfile();
  const parsed = idSchema.safeParse(formData.get("id"));
  if (!parsed.success) return;

  const supabase = await createClient();
  const { error } = await supabase
    .from("personas")
    .update({ is_default: true })
    .eq("id", parsed.data)
    .eq("owner_id", user.id);
  if (error) {
    console.error("[personas] 기본 바꾸기 실패", error);
    throw new Error("기본 페르소나를 바꾸지 못했습니다.");
  }
  revalidatePath(LIST_PATH, "layout");
}

/**
 * 페르소나 삭제. 기본을 지우면 DB 트리거가 남은 것 중 가장 최근에 고친 것을 기본으로 올린다.
 * 이 페르소나를 쓰던 채팅방은 persona_id가 비워진다(on delete set null).
 */
export async function deletePersona(formData: FormData): Promise<void> {
  const { user } = await requireProfile();
  const parsed = idSchema.safeParse(formData.get("id"));
  if (!parsed.success) redirect(LIST_PATH);

  const supabase = await createClient();
  const { data, error } = await supabase
    .from("personas")
    .delete()
    .eq("id", parsed.data)
    .eq("owner_id", user.id)
    .select("avatar_url");
  if (error) {
    console.error("[personas] 삭제 실패", error);
    throw new Error("페르소나를 지우지 못했습니다.");
  }

  const { url: supabaseUrl } = requireSupabaseEnv();
  const oldPath = avatarPathFromUrl(data?.[0]?.avatar_url, supabaseUrl, user.id);
  if (oldPath) await removeAvatarObject(oldPath, "personas");

  revalidatePath(LIST_PATH, "layout");
  redirect(LIST_PATH);
}
