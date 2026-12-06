"use client";

import {
  ArrowDownIcon,
  ArrowUpIcon,
  BookmarkIcon,
  BookmarkPlusIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { MAX_BOOKMARKS } from "@/lib/ui/bookmarks";

/** 채팅 머리(스크롤해도 위에 붙어 있다)의 id — 메시지로 옮겨 갈 때 머리 아래에 오게 높이를 잰다 */
export const ROOM_HEADER_ID = "room-header";

/** 위·아래 끝에서 이만큼(px) 안이면 그 방향 버튼을 숨긴다 */
const EDGE = 120;

export type BookmarkEntry = { seq: number; name: string; excerpt: string };

function headerBottom(): number {
  return document.getElementById(ROOM_HEADER_ID)?.getBoundingClientRect().bottom ?? 0;
}

/** seq 메시지로 부드럽게 옮겨 가고(머리 아래), 잠깐 깜빡여 어디인지 알린다 */
export function scrollToMessage(seq: number) {
  const el = document.querySelector<HTMLElement>(`[data-seq="${seq}"]`);
  if (!el) return;
  const top = el.getBoundingClientRect().top + window.scrollY - headerBottom() - 12;
  window.scrollTo({ top: Math.max(0, top), behavior: "smooth" });
  el.animate?.([{ opacity: 0.35 }, { opacity: 1 }], { duration: 700, delay: 300, iterations: 2 });
}

/** 지금 화면 맨 위(머리 바로 아래)에 보이는 메시지의 seq */
function topVisibleSeq(): number | null {
  const limit = headerBottom();
  for (const el of document.querySelectorAll<HTMLElement>("[data-seq]")) {
    if (el.getBoundingClientRect().bottom > limit + 8) return Number(el.dataset.seq);
  }
  return null;
}

/**
 * 채팅 화면의 맨 위로·맨 아래로·책갈피 버튼. 입력칸 바로 위 오른쪽에 떠 있다(입력칸이 커져도 따라 올라간다).
 * - 위·아래 버튼은 그 끝에 있을 때 숨긴다.
 * - 책갈피: 메시지 ⋮ 메뉴(또는 마지막 메시지 도구 줄)에서 달고, 여기서 "지금 보는 곳"을 달거나 목록에서 옮겨 간다.
 */
export function ChatScrollNav({
  bookmarks,
  onToggleBookmark,
  onClearBookmarks,
}: {
  /** 대화에 지금 있는 책갈피만(되감기로 사라진 것은 빼고) */
  bookmarks: BookmarkEntry[];
  onToggleBookmark: (seq: number) => void;
  onClearBookmarks: () => void;
}) {
  const [edges, setEdges] = useState({ top: true, bottom: true });

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const doc = document.documentElement;
        setEdges({
          top: window.scrollY < EDGE,
          bottom: window.innerHeight + window.scrollY >= doc.scrollHeight - EDGE,
        });
      });
    };
    measure();
    window.addEventListener("scroll", measure, { passive: true });
    window.addEventListener("resize", measure);
    // 메시지가 늘어 문서 높이가 바뀌어도 다시 잰다
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    return () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("scroll", measure);
      window.removeEventListener("resize", measure);
      observer.disconnect();
    };
  }, []);

  const button = "size-9 rounded-full bg-background/90 shadow-md backdrop-blur";
  const full = bookmarks.length >= MAX_BOOKMARKS;

  return (
    <div className="pointer-events-none absolute right-0 bottom-full mb-3 flex flex-col items-end gap-2">
      {!edges.top && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className={`pointer-events-auto ${button}`}
          aria-label="맨 위로"
          title="맨 위로"
          onClick={() => window.scrollTo({ top: 0, behavior: "smooth" })}
        >
          <ArrowUpIcon />
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="outline"
            size="icon"
            className={`pointer-events-auto relative ${button}`}
            aria-label={`책갈피 ${bookmarks.length}개`}
            title="책갈피"
          >
            <BookmarkIcon className={bookmarks.length > 0 ? "fill-current" : undefined} />
            {bookmarks.length > 0 && (
              <span
                aria-hidden
                className="absolute -top-1 -right-1 flex min-w-4 items-center justify-center rounded-full bg-primary px-1 text-[10px] leading-4 text-primary-foreground tabular-nums"
              >
                {bookmarks.length}
              </span>
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" side="top" className="max-h-[60dvh] w-72 overflow-auto">
          <DropdownMenuItem
            disabled={full}
            onSelect={() => {
              const seq = topVisibleSeq();
              if (seq !== null && !bookmarks.some((b) => b.seq === seq)) onToggleBookmark(seq);
            }}
          >
            <BookmarkPlusIcon />
            {full ? `책갈피는 ${MAX_BOOKMARKS}개까지예요` : "지금 보는 곳에 책갈피"}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuLabel>책갈피</DropdownMenuLabel>
          {bookmarks.length === 0 ? (
            <p className="px-2 pb-2 text-xs text-muted-foreground">
              메시지 ⋮ 메뉴의 &quot;책갈피&quot;로 원하는 곳을 표시해 두세요.
            </p>
          ) : (
            <>
              {bookmarks.map((b) => (
                <DropdownMenuItem
                  key={b.seq}
                  onSelect={() => scrollToMessage(b.seq)}
                  className="flex-col items-start gap-0"
                >
                  <span className="text-xs text-muted-foreground">{b.name}</span>
                  <span className="line-clamp-1 w-full">{b.excerpt || "(빈 메시지)"}</span>
                </DropdownMenuItem>
              ))}
              <DropdownMenuSeparator />
              <DropdownMenuItem
                onSelect={() => {
                  if (window.confirm("이 방의 책갈피를 모두 지울까요?")) onClearBookmarks();
                }}
              >
                <Trash2Icon />
                책갈피 모두 지우기
              </DropdownMenuItem>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {!edges.bottom && (
        <Button
          type="button"
          variant="outline"
          size="icon"
          className={`pointer-events-auto ${button}`}
          aria-label="맨 아래로"
          title="맨 아래로"
          onClick={() =>
            window.scrollTo({ top: document.documentElement.scrollHeight, behavior: "smooth" })
          }
        >
          <ArrowDownIcon />
        </Button>
      )}
    </div>
  );
}
