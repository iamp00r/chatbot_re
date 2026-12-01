import "server-only";

import { randomUUID } from "node:crypto";

import {
  AVATAR_BUCKET,
  avatarObjectPath,
  checkAvatarFile,
  isAvatarType,
} from "@/lib/characters/avatar";
import { createClient } from "@/lib/supabase/server";

/**
 * 아바타 올리기·지우기 (서버 액션 공용 — 캐릭터 M1-1, 페르소나 M1-6).
 * 사용자 JWT 클라이언트로 하므로 저장소 정책(첫 폴더 = 본인 id)이 최종 방어선이다.
 */

type Supabase = Awaited<ReturnType<typeof createClient>>;

/** 폼에서 아바타 입력 읽기. `file`이 있으면 새 사진, `remove`면 지우기. 문제가 있으면 `problem`. */
export function readAvatarInput(formData: FormData): {
  file: File | null;
  remove: boolean;
  problem: string | null;
} {
  const avatar = formData.get("avatar");
  const file = avatar instanceof File && avatar.size > 0 ? avatar : null;
  return {
    file,
    remove: formData.get("removeAvatar") === "1",
    problem: file ? checkAvatarFile(file) : null,
  };
}

/** 새 사진을 올리고 공개 주소를 돌려준다. 실패하면 null(이유는 로그). */
export async function uploadAvatar(
  supabase: Supabase,
  userId: string,
  file: File,
  logTag: string,
): Promise<{ path: string; url: string } | null> {
  if (!isAvatarType(file.type)) return null;
  const path = avatarObjectPath(userId, randomUUID(), file.type);
  const { error } = await supabase.storage
    .from(AVATAR_BUCKET)
    .upload(path, file, { contentType: file.type, upsert: false });
  if (error) {
    console.error(`[${logTag}] 아바타 업로드 실패`, error);
    return null;
  }
  return { path, url: supabase.storage.from(AVATAR_BUCKET).getPublicUrl(path).data.publicUrl };
}

/** 저장소 객체 지우기. 정리용이라 실패해도 경고만 남긴다. */
export async function removeAvatarObject(path: string, logTag: string): Promise<void> {
  const supabase = await createClient();
  const { error } = await supabase.storage.from(AVATAR_BUCKET).remove([path]);
  if (error) console.warn(`[${logTag}] 옛 아바타 삭제 실패(무시)`, error);
}
