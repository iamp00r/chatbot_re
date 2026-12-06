"use client";

import { ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { toggleRoomLike } from "@/app/rooms/actions";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useReplyStateVisible } from "@/hooks/use-reply-state-visible";
import { useRoomBookmarks } from "@/hooks/use-room-bookmarks";
import { isSettled, useRoomStream, variantsOf, type ChatMessage } from "@/hooks/use-room-stream";
import { bookmarkExcerpt } from "@/lib/ui/bookmarks";

import { ChatScrollNav, type BookmarkEntry } from "./chat-scroll-nav";

import { MemoryNewsToast, useMemoryNews } from "./memory-news";
import { MessageItem, TOOL_BUTTON, ToolLabel } from "./message-item";

/**
 * 채팅 화면의 대화 목록 + 입력칸 (M1-5). 메시지는 서술 형식으로 그리고 옆에 아바타를 붙인다(M1-6).
 * 마지막 캐릭터 답(인트로 제외) 아래에는 후보 넘기기(‹ 2/3 ›)와 "다시 생성"(M1-7).
 * 그 아래 도구 줄에 좋아요(M1-18)·수정·삭제(M1-8)·프롬프트 보기(M1-10)도 함께 있고, 위의 메시지들은 말풍선 옆 ⋮ 메뉴(수정·여기로 되감기·삭제). 메시지 그리기는 `message-item.tsx`.
 * 입력칸 위 오른쪽에 맨 위로·맨 아래로·책갈피 버튼(`chat-scroll-nav.tsx`). 책갈피는 메시지 ⋮ 메뉴·도구 줄에서 단다.
 * 서버 컴포넌트(`/rooms/[id]/page.tsx`)가 저장된 메시지를 읽어 넘기고, 이후는 이 컴포넌트가 이어 그린다.
 */

export const MAX_MESSAGE_CHARS = 2000;
/** 같은 seq의 후보는 10개까지(DB 함수 begin_regenerate와 같다) */
export const MAX_VARIANTS = 10;

type Props = {
  roomId: string;
  initialMessages: ChatMessage[];
  characters: { id: string; name: string; avatarUrl: string | null }[];
  myName: string;
  myAvatarUrl: string | null;
  /** 인트로 마지막 seq. 이 seq 이하의 답은 다시 만들지 않는다 */
  introLastSeq: number;
  /** 좋아요한 답의 id(M1-18) */
  likedMessageIds?: string[];
  /** 이 방 기억 기록의 마지막 번호 — 새 기억 알림(M2-10)의 기준 */
  memorySince?: number;
};

export function RoomChat({
  roomId,
  initialMessages,
  characters,
  myName,
  myAvatarUrl,
  introLastSeq,
  likedMessageIds = [],
  memorySince = 0,
}: Props) {
  const speakerId = characters[0]?.id ?? null;
  const { messages, status, error, send, regenerate, selectVariant, edit, remove, rewind, stop } =
    useRoomStream(roomId, initialMessages, speakerId);
  const [draft, setDraft] = useState("");
  // 상태창(M2-19) 보이기 — 채팅 머리 ⋮ 메뉴에서 바꾼다
  const [showState] = useReplyStateVisible();
  // 좋아요(M1-18): 누르면 바로 표시를 바꾸고, 서버가 거절하면 되돌린다
  const [liked, setLiked] = useState(() => new Set(likedMessageIds));
  async function toggleLike(messageId: string): Promise<string | null> {
    const flip = (on: boolean) =>
      setLiked((prev) => {
        const next = new Set(prev);
        if (on) next.add(messageId);
        else next.delete(messageId);
        return next;
      });
    const was = liked.has(messageId);
    flip(!was);
    const result = await toggleRoomLike(roomId, messageId);
    if (!result.ok) {
      flip(was);
      return result.error;
    }
    flip(result.liked);
    return null;
  }
  // 책갈피(이 브라우저에 방마다 저장)
  const { bookmarks, toggle: toggleBookmark, clear: clearBookmarks } = useRoomBookmarks(roomId);
  const endRef = useRef<HTMLDivElement>(null);
  const busy = status !== "idle";

  // 새 기억 알림(M2-10): 답이 끝나면(바쁨 → 한가) 서버의 기억 정리를 잠깐 지켜본다
  const news = useMemoryNews(roomId, memorySince);
  const wasBusy = useRef(false);
  const { check: checkNews } = news;
  useEffect(() => {
    if (wasBusy.current && !busy) checkNews();
    wasBusy.current = busy;
  }, [busy, checkNews]);
  const length = [...draft].length;
  const tooLong = length > MAX_MESSAGE_CHARS;
  const canSend = !busy && draft.trim() !== "" && !tooLong;

  // 새 메시지·새 글자가 오면 맨 아래로
  const lastContent = messages.at(-1)?.content;
  useEffect(() => {
    // 그리기가 끝난 다음 프레임에 (첫 화면에서도 맨 아래 대화부터 보이게)
    const frame = requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    return () => cancelAnimationFrame(frame);
  }, [messages.length, lastContent]);

  async function submit() {
    if (!canSend) return;
    const content = draft.trim();
    setDraft("");
    const accepted = await send(content);
    if (!accepted) setDraft(content); // 서버가 받지 않았으면 글을 되돌린다
  }

  const speakerOf = (m: ChatMessage) => {
    if (m.role === "user") return { name: myName, avatarUrl: myAvatarUrl };
    const c = characters.find((x) => x.id === m.characterId);
    return { name: c?.name ?? "캐릭터", avatarUrl: c?.avatarUrl ?? null };
  };

  // 대화에 지금 있는 책갈피만 목록에(되감기로 사라진 seq는 빼고)
  const bookmarkEntries: BookmarkEntry[] = bookmarks.flatMap((seq) => {
    const m = messages.find((x) => x.seq === seq);
    if (!m) return [];
    const name = m.role === "narrator" || m.role === "system" ? "내레이션" : speakerOf(m).name;
    return [{ seq, name, excerpt: bookmarkExcerpt(m.content) }];
  });

  return (
    <>
      <ol className="flex flex-1 flex-col gap-4" aria-label="대화">
        {messages.map((m, i) => {
          const isLastReply =
            i === messages.length - 1 && m.role === "character" && m.seq > introLastSeq;
          return (
            <MessageItem
              key={m.seq}
              message={m}
              {...speakerOf(m)}
              isLast={i === messages.length - 1}
              canAct={!busy && isSettled(m) && isSaved(m)}
              onEdit={(content) => edit(m.id, content)}
              onDelete={() => remove(m.id)}
              laterCount={messages.length - 1 - i}
              onRewind={() => rewind(m.seq)}
              roomId={roomId}
              canInspect={m.role === "character" && m.seq > introLastSeq}
              liked={liked.has(m.id)}
              onLike={() => toggleLike(m.id)}
              showState={showState}
              bookmarked={bookmarks.includes(m.seq)}
              onBookmark={() => toggleBookmark(m.seq)}
              variantTools={
                isLastReply && (
                  <VariantControls
                    message={m}
                    busy={busy}
                    onSelect={selectVariant}
                    onRegenerate={() => void regenerate()}
                  />
                )
              }
            />
          );
        })}
      </ol>

      <form
        className="sticky bottom-0 z-10 flex flex-col gap-2 border-t bg-background py-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <ChatScrollNav
          bookmarks={bookmarkEntries}
          onToggleBookmark={toggleBookmark}
          onClearBookmarks={clearBookmarks}
        />
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <div className="flex items-end gap-2">
          <Textarea
            aria-label="메시지"
            placeholder={`${myName}(으)로 말하기`}
            title="Enter 보내기 · Shift+Enter 줄바꿈"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // 한글 조합 중 Enter는 글자 확정이므로 보내지 않는다
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                void submit();
              }
            }}
            aria-invalid={tooLong || undefined}
            className="max-h-48 min-h-11 resize-none"
            rows={1}
          />
          {busy ? (
            <Button type="button" variant="outline" onClick={stop}>
              중단
            </Button>
          ) : (
            <Button type="submit" disabled={!canSend}>
              보내기
            </Button>
          )}
        </div>
        <p
          className={
            tooLong
              ? "text-right text-xs text-destructive"
              : "text-right text-xs text-muted-foreground"
          }
        >
          {length.toLocaleString()} / {MAX_MESSAGE_CHARS.toLocaleString()}
        </p>
      </form>
      <MemoryNewsToast roomId={roomId} toast={news.toast} onDismiss={news.dismiss} />
      {/* 페이지 맨 끝(고정 입력칸 아래). 여기로 스크롤하면 마지막 메시지가 입력칸 바로 위에 온다 */}
      <div ref={endRef} />
    </>
  );
}

/** 마지막 캐릭터 답의 후보 넘기기와 다시 생성 (M1-7) */
function VariantControls({
  message,
  busy,
  onSelect,
  onRegenerate,
}: {
  message: ChatMessage;
  busy: boolean;
  onSelect: (variant: number) => void;
  onRegenerate: () => void;
}) {
  // 받는 중인 새 답은 아직 목록에 없다 → 목록 끝(다음 번호)에 있는 것으로 센다
  const list = variantsOf(message);
  const streaming = !isSettled(message);
  const count = streaming ? list.length + 1 : list.length;
  const index = streaming ? count - 1 : list.findIndex((v) => v.variant === (message.variant ?? 0));
  if (message.status === "error") return null;
  const full = list.length >= MAX_VARIANTS;

  // 메시지 도구 줄(message-item.tsx) 안에 수정·삭제와 나란히 들어간다
  return (
    <>
      {count > 1 && (
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label="이전 답"
            disabled={busy || index <= 0}
            onClick={() => onSelect(list[index - 1].variant)}
          >
            <ChevronLeftIcon />
          </Button>
          <span className="min-w-9 text-center tabular-nums" aria-label="답 번호">
            {index + 1} / {count}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7"
            aria-label="다음 답"
            disabled={busy || index >= list.length - 1}
            onClick={() => onSelect(list[index + 1].variant)}
          >
            <ChevronRightIcon />
          </Button>
        </>
      )}
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={TOOL_BUTTON}
        disabled={busy || full}
        title={full ? `답은 ${MAX_VARIANTS}개까지 만들 수 있어요` : "다시 생성"}
        onClick={onRegenerate}
      >
        <RefreshCwIcon />
        <ToolLabel>다시 생성</ToolLabel>
      </Button>
    </>
  );
}

/** DB에 저장된 메시지인지(보내는 중의 임시 id가 아님) */
function isSaved(m: ChatMessage): boolean {
  return !m.id.startsWith("local-") && m.id !== "pending-reply";
}
