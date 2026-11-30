"use client";

import { useCallback, useState } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { checkAvatarFile } from "@/lib/characters/avatar";
import { resizeAvatar } from "@/lib/characters/resize";

/**
 * 아바타 고르기·지우기 (캐릭터 M1-1, 페르소나 M1-6 공용).
 * 고른 파일은 브라우저에서 512px 정사각형으로 줄여 state에 들고 있다가, 폼이 제출할 때 FormData에 넣는다
 * (`avatar` 파일, 지우기면 `removeAvatar=1`). 서버 쪽은 `src/lib/characters/avatar-storage.ts`.
 */
export function useAvatarField(initialUrl: string | null, onEdit?: () => void) {
  const [initial] = useState(initialUrl);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string | null>(initialUrl);
  const [remove, setRemove] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function pick(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = ""; // 같은 파일을 다시 골라도 change가 나게
    if (!picked) return;
    onEdit?.();
    setBusy(true);
    try {
      let next = picked;
      try {
        next = await resizeAvatar(picked);
      } catch {
        // 줄이지 못하면 원본 그대로(아래 검사에서 크기·형식을 거른다)
      }
      const problem = checkAvatarFile(next);
      if (problem) {
        setError(problem);
        return;
      }
      setError(null);
      setFile(next);
      setRemove(false);
      setPreview(URL.createObjectURL(next));
    } finally {
      setBusy(false);
    }
  }

  function clear() {
    onEdit?.();
    setFile(null);
    setPreview(null);
    setRemove(true);
    setError(null);
  }

  /** 화면이 숨겨질 때 처음 값으로 */
  const reset = useCallback(() => {
    setFile(null);
    setPreview(initial);
    setRemove(false);
    setError(null);
  }, [initial]);

  function appendTo(fd: FormData) {
    if (file) fd.set("avatar", file);
    if (remove) fd.set("removeAvatar", "1");
  }

  return { preview, busy, error, dirty: file !== null || remove, pick, clear, reset, appendTo };
}

export function AvatarField({
  id,
  field,
  error,
  label = "이미지 고르기",
}: {
  id: string;
  field: ReturnType<typeof useAvatarField>;
  /** 보여 줄 오류(브라우저 검사 오류가 우선, 없으면 서버 오류) */
  error?: string;
  label?: string;
}) {
  return (
    <div className="flex items-center gap-4">
      <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-xs text-muted-foreground">
        {field.preview ? (
          // 미리보기(blob:)와 Supabase 공개 주소를 함께 쓰므로 next/image 대신 img
          // eslint-disable-next-line @next/next/no-img-element
          <img src={field.preview} alt="아바타 미리보기" className="size-full object-cover" />
        ) : (
          "없음"
        )}
      </div>
      <div className="flex flex-col gap-2">
        <div className="flex gap-2">
          <Label
            htmlFor={id}
            className="inline-flex h-8 cursor-pointer items-center rounded-md border px-3 shadow-xs hover:bg-accent"
          >
            {field.busy ? "준비 중…" : label}
          </Label>
          <input
            id={id}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            onChange={field.pick}
            aria-describedby={`${id}-hint`}
            aria-invalid={error ? true : undefined}
          />
          {field.preview && (
            <Button type="button" variant="ghost" size="sm" onClick={field.clear}>
              지우기
            </Button>
          )}
        </div>
        <p id={`${id}-hint`} className="text-xs text-muted-foreground">
          PNG·JPG·WEBP. 가운데를 정사각형으로 잘라 512px로 줄여 올려요.
        </p>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
      </div>
    </div>
  );
}
