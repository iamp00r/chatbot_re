import { cn } from "@/lib/utils";

/**
 * 채팅 메시지 옆 동그란 아바타 (M1-6). 사진이 없으면 이름 첫 글자.
 * 주소는 서버(`getMyRoom`)가 우리 Storage 버킷 주소인지 걸러서 넘긴다(외부 주소를 불러오지 않게).
 * 이름은 바로 옆에 글자로 보이므로 그림은 보조 기술에 숨긴다. 첫 글자도 CSS(`content: attr(…)`)로 그려
 * 메시지의 글(textContent)에 섞이지 않게 한다.
 */
export function ChatAvatar({
  url,
  name,
  className,
}: {
  url: string | null;
  name: string;
  className?: string;
}) {
  return (
    <span
      aria-hidden
      data-testid="chat-avatar"
      data-initial={url ? undefined : ([...name.trim()][0] ?? "?")}
      className={cn(
        "flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-sm font-medium text-muted-foreground select-none before:content-[attr(data-initial)]",
        className,
      )}
    >
      {url && (
        // Supabase 공개 주소라 next/image 설정 없이 img
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" className="size-full object-cover" />
      )}
    </span>
  );
}
