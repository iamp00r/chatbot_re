/**
 * 아바타 이미지 규칙(Supabase Storage `avatars` 버킷). 순수 함수만 둔다(클라이언트·서버 공용, 테스트 대상).
 * 버킷 설정·정책: supabase/migrations/20261130000001_avatar_storage.sql
 */

export const AVATAR_BUCKET = "avatars";
/** 버킷의 file_size_limit과 같다. 브라우저가 512px로 줄여 올리므로 보통 100KB 안팎이다. */
export const AVATAR_MAX_BYTES = 1024 * 1024;
/** 브라우저에서 줄일 크기(정사각형 한 변, px). */
export const AVATAR_SIZE = 512;

export const AVATAR_TYPES = {
  "image/webp": "webp",
  "image/png": "png",
  "image/jpeg": "jpg",
} as const;
export type AvatarType = keyof typeof AVATAR_TYPES;

export function isAvatarType(type: string): type is AvatarType {
  return Object.hasOwn(AVATAR_TYPES, type);
}

/** 올리기 전 검사. 문제가 있으면 사용자에게 보여 줄 메시지, 없으면 null. */
export function checkAvatarFile(file: { size: number; type: string }): string | null {
  if (!isAvatarType(file.type)) return "이미지는 PNG, JPG, WEBP만 올릴 수 있습니다.";
  if (file.size > AVATAR_MAX_BYTES) return "이미지는 1MB 이하만 올릴 수 있습니다.";
  if (file.size === 0) return "빈 파일입니다.";
  return null;
}

/** 저장 경로: `<사용자 id>/<무작위 id>.<확장자>`. 첫 폴더가 사용자 id여야 정책이 허용한다. */
export function avatarObjectPath(userId: string, fileId: string, type: AvatarType): string {
  return `${userId}/${fileId}.${AVATAR_TYPES[type]}`;
}

/**
 * 저장된 공개 주소에서 객체 경로를 되찾는다(교체·삭제 때 옛 파일을 지우려고).
 * 우리 버킷의 공개 주소이면서 그 사용자 폴더 안일 때만 경로를, 아니면 null을 돌려준다.
 */
export function avatarPathFromUrl(
  url: string | null | undefined,
  supabaseUrl: string,
  userId: string,
): string | null {
  if (!url) return null;
  const prefix = `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${AVATAR_BUCKET}/`;
  if (!url.startsWith(prefix)) return null;
  const path = decodeURIComponent(url.slice(prefix.length).split(/[?#]/)[0]);
  const [folder, name, ...rest] = path.split("/");
  if (folder !== userId || !name || rest.length > 0 || name.includes("..")) return null;
  return path;
}

/**
 * 우리 버킷의 공개 주소인지. 남에게 보여 주는 화면(링크 공유 작품)에서 쓴다.
 * avatar_url은 앱이 채우지만 사용자가 자기 JWT로 PostgREST에 직접 아무 주소나 넣을 수 있어,
 * 그대로 남의 브라우저에 그리면 외부 주소(추적 픽셀 등)를 불러오게 된다.
 */
export function isOwnStorageAvatarUrl(
  url: string | null | undefined,
  supabaseUrl: string,
): boolean {
  if (!url) return false;
  const prefix = `${supabaseUrl.replace(/\/+$/, "")}/storage/v1/object/public/${AVATAR_BUCKET}/`;
  if (!url.startsWith(prefix)) return false;
  const rest = url.slice(prefix.length);
  return /^[0-9a-f-]{36}\/[0-9A-Za-z-]+\.(webp|png|jpg)$/.test(rest);
}
