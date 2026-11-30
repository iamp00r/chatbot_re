"use client";

import { useEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useRoomStream, type ChatMessage } from "@/hooks/use-room-stream";

/**
 * 채팅 화면의 대화 목록 + 입력칸 (M1-5). 서술 형식(*행동* 이탤릭)은 M1-6.
 * 서버 컴포넌트(`/rooms/[id]/page.tsx`)가 저장된 메시지를 읽어 넘기고, 이후는 이 컴포넌트가 이어 그린다.
 */

export const MAX_MESSAGE_CHARS = 2000;

type Props = {
  roomId: string;
  initialMessages: ChatMessage[];
  characters: { id: string; name: string }[];
  myName: string;
};

export function RoomChat({ roomId, initialMessages, characters, myName }: Props) {
  const speakerId = characters[0]?.id ?? null;
  const { messages, status, error, send, stop } = useRoomStream(roomId, initialMessages, speakerId);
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

  const nameOf = (m: ChatMessage) =>
    m.role === "user" ? myName : (characters.find((c) => c.id === m.characterId)?.name ?? "캐릭터");

  return (
    <>
      <ol className="flex flex-1 flex-col gap-4" aria-label="대화">
        {messages.map((m) => (
          <MessageItem key={m.id} message={m} name={nameOf(m)} />
        ))}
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

function MessageItem({ message, name }: { message: ChatMessage; name: string }) {
  if (message.role === "narrator" || message.role === "system") {
    return <li className="whitespace-pre-wrap text-muted-foreground italic">{message.content}</li>;
  }
  const isMe = message.role === "user";
  const status = message.status;
  return (
    <li
      className={isMe ? "flex flex-col items-end gap-1" : "flex flex-col items-start gap-1"}
      aria-busy={status === "waiting" || status === "streaming" || undefined}
    >
      <span className="text-xs text-muted-foreground">{name}</span>
      {status === "error" ? (
        <p className="max-w-[85%] rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
          답을 받지 못했어요.
        </p>
      ) : (
        <p
          className={
            isMe
              ? "max-w-[85%] rounded-lg bg-primary px-3 py-2 whitespace-pre-wrap text-primary-foreground"
              : "max-w-[85%] rounded-lg bg-muted px-3 py-2 whitespace-pre-wrap"
          }
        >
          {status === "waiting" ? (
            <span className="text-muted-foreground">입력 중…</span>
          ) : (
            message.content
          )}
          {status === "streaming" && <span className="ml-0.5 animate-pulse">▍</span>}
        </p>
      )}
      {status === "stopped" && <span className="text-xs text-muted-foreground">중단됨</span>}
    </li>
  );
}
