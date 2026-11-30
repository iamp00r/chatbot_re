import { describe, expect, it } from "vitest";

import {
  AVATAR_MAX_BYTES,
  avatarObjectPath,
  avatarPathFromUrl,
  checkAvatarFile,
} from "@/lib/characters/avatar";

const SUPA = "https://abc.supabase.co";
const USER = "00000000-0000-0000-0000-00000000000a";
const OTHER = "00000000-0000-0000-0000-00000000000b";

describe("checkAvatarFile", () => {
  it("PNG·JPG·WEBP 1MB 이하만 받는다", () => {
    expect(checkAvatarFile({ type: "image/webp", size: 50_000 })).toBeNull();
    expect(checkAvatarFile({ type: "image/gif", size: 50_000 })).toMatch(/PNG, JPG, WEBP/);
    expect(checkAvatarFile({ type: "image/svg+xml", size: 100 })).not.toBeNull();
    expect(checkAvatarFile({ type: "image/png", size: AVATAR_MAX_BYTES + 1 })).toMatch(/1MB/);
    expect(checkAvatarFile({ type: "image/png", size: 0 })).not.toBeNull();
  });
});

describe("아바타 경로", () => {
  it("첫 폴더가 사용자 id다(저장소 정책 조건)", () => {
    expect(avatarObjectPath(USER, "f1", "image/webp")).toBe(`${USER}/f1.webp`);
    expect(avatarObjectPath(USER, "f1", "image/jpeg")).toBe(`${USER}/f1.jpg`);
  });

  it("공개 주소에서 본인 폴더의 경로만 되찾는다", () => {
    const url = `${SUPA}/storage/v1/object/public/avatars/${USER}/f1.webp`;
    expect(avatarPathFromUrl(url, SUPA, USER)).toBe(`${USER}/f1.webp`);
    expect(avatarPathFromUrl(`${url}?v=1`, `${SUPA}/`, USER)).toBe(`${USER}/f1.webp`);
    // 남의 폴더, 다른 버킷, 외부 주소, 하위 폴더, 상위 이동은 null
    expect(avatarPathFromUrl(url, SUPA, OTHER)).toBeNull();
    expect(
      avatarPathFromUrl(`${SUPA}/storage/v1/object/public/other/${USER}/f1.webp`, SUPA, USER),
    ).toBeNull();
    expect(avatarPathFromUrl("https://lh3.googleusercontent.com/a/x", SUPA, USER)).toBeNull();
    expect(
      avatarPathFromUrl(`${SUPA}/storage/v1/object/public/avatars/${USER}/a/b.webp`, SUPA, USER),
    ).toBeNull();
    expect(
      avatarPathFromUrl(`${SUPA}/storage/v1/object/public/avatars/${USER}/..`, SUPA, USER),
    ).toBeNull();
    expect(avatarPathFromUrl(null, SUPA, USER)).toBeNull();
  });
});
