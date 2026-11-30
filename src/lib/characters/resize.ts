import { AVATAR_SIZE } from "./avatar";

/**
 * 브라우저 전용: 고른 이미지를 가운데 기준 정사각형으로 잘라 AVATAR_SIZE px로 줄인다.
 * 휴대폰 사진(수 MB)도 100KB 안팎이 되어 서버 액션 본문 한도(1MB)와 버킷 한도 안에 들어간다.
 * WEBP로 인코딩하지 못하는 브라우저는 PNG를 돌려주므로 결과 type을 그대로 쓴다.
 */
export async function resizeAvatar(file: File): Promise<File> {
  const bitmap = await createImageBitmap(file);
  try {
    const side = Math.min(bitmap.width, bitmap.height);
    const size = Math.min(AVATAR_SIZE, side);
    const canvas = document.createElement("canvas");
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("canvas 2d를 쓸 수 없습니다.");
    ctx.imageSmoothingQuality = "high";
    ctx.drawImage(
      bitmap,
      (bitmap.width - side) / 2,
      (bitmap.height - side) / 2,
      side,
      side,
      0,
      0,
      size,
      size,
    );
    const blob = await new Promise<Blob | null>((resolve) =>
      canvas.toBlob(resolve, "image/webp", 0.85),
    );
    if (!blob) throw new Error("이미지를 변환하지 못했습니다.");
    const ext = blob.type === "image/webp" ? "webp" : "png";
    return new File([blob], `avatar.${ext}`, { type: blob.type });
  } finally {
    bitmap.close();
  }
}
