"use client";

import { ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { isSettled, useRoomStream, variantsOf, type ChatMessage } from "@/hooks/use-room-stream";
import { cn } from "@/lib/utils";

import { ChatAvatar } from "./chat-avatar";
import { Narration } from "./narration";

/**
 * 채팅 화면의 대화 목록 + 입력칸 (M1-5). 메시지는 서술 형식으로 그리고 옆에 아바타를 붙인다(M1-6).
 * 마지막 캐릭터 답(인트로 제외) 아래에는 후보 넘기기(‹ 2/3 ›)와 "다시 생성"(M1-7).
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
};

export function RoomChat({
  roomId,
  initialMessages,
  characters,
  myName,
  myAvatarUrl,
  introLastSeq,
}: Props) {
  const speakerId = characters[0]?.id ?? null;
  const { messages, status, error, send, regenerate, selectVariant, stop } = useRoomStream(
    roomId,
    initialMessages,
    speakerId,
  );
  const [draft, setDraft] = useState("");
  const endRef = useRef<HTMLDivElement>(null);
  const busy = status !== "idle";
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
              footer={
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
        className="sticky bottom-0 flex flex-col gap-2 border-t bg-background py-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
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
      {/* 페이지 맨 끝(고정 입력칸 아래). 여기로 스크롤하면 마지막 메시지가 입력칸 바로 위에 온다 */}
      <div ref={endRef} />
    </>
  );
}

function MessageItem({
  message,
  name,
  avatarUrl,
  footer,
}: {
  message: ChatMessage;
  name: string;
  avatarUrl: string | null;
  /** 말풍선 아래(마지막 답의 넘기기·다시 생성) */
  footer?: React.ReactNode;
}) {
  if (message.role === "narrator" || message.role === "system") {
    return (
      <li className="text-muted-foreground italic">
        <Narration text={message.content} />
      </li>
    );
  }
  const isMe = message.role === "user";
  const status = message.status;
  return (
    <li
      className={cn("flex items-start gap-2", isMe && "flex-row-reverse")}
      aria-busy={status === "waiting" || status === "streaming" || undefined}
    >
      <ChatAvatar url={avatarUrl} name={name} />
      <div className={cn("flex min-w-0 flex-1 flex-col gap-1", isMe ? "items-end" : "items-start")}>
        <span className="text-xs text-muted-foreground">{name}</span>
        {status === "error" ? (
          <p className="max-w-[85%] rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
            답을 받지 못했어요.
          </p>
        ) : (
          <div
            className={cn(
              "max-w-[85%] rounded-lg px-3 py-2",
              isMe ? "bg-primary text-primary-foreground" : "bg-muted",
            )}
          >
            {status === "waiting" ? (
              <span className="text-muted-foreground">입력 중…</span>
            ) : (
              <Narration
                text={message.content}
                tone={isMe ? "primary" : "muted"}
                trailing={status === "streaming" && <span className="ml-0.5 animate-pulse">▍</span>}
              />
            )}
          </div>
        )}
        {status === "stopped" && <span className="text-xs text-muted-foreground">중단됨</span>}
        {footer}
      </div>
    </li>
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

  return (
    <div className="flex items-center gap-1 text-xs text-muted-foreground">
      {count > 1 && (
        <>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
            aria-label="이전 답"
            disabled={busy || index <= 0}
            onClick={() => onSelect(list[index - 1].variant)}
          >
            <ChevronLeftIcon />
          </Button>
          <span className="min-w-10 text-center tabular-nums" aria-label="답 번호">
            {index + 1} / {count}
          </span>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8"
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
        disabled={busy || full}
        title={full ? `답은 ${MAX_VARIANTS}개까지 만들 수 있어요` : undefined}
        onClick={onRegenerate}
      >
        <RefreshCwIcon />
        다시 생성
      </Button>
    </div>
  );
}
