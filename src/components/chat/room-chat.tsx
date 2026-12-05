"use client";

import { ChevronLeftIcon, ChevronRightIcon, RefreshCwIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";

import { setRoomAutoContinue, setRoomScene, toggleRoomLike } from "@/app/rooms/actions";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useReplyStateVisible } from "@/hooks/use-reply-state-visible";
import { isSettled, useRoomStream, variantsOf, type ChatMessage } from "@/hooks/use-room-stream";

import { CastBar, type CastBarCharacter } from "./cast-bar";
import { MemoryNewsToast, useMemoryNews } from "./memory-news";
import { MessageItem, TOOL_BUTTON, ToolLabel } from "./message-item";

/**
 * 채팅 화면의 대화 목록 + 입력칸 (M1-5). 메시지는 서술 형식으로 그리고 옆에 아바타를 붙인다(M1-6).
 * 마지막 캐릭터 답(인트로 제외) 아래에는 후보 넘기기(‹ 2/3 ›)와 "다시 생성"(M1-7).
 * 그 아래 도구 줄에 좋아요(M1-18)·수정·삭제(M1-8)·프롬프트 보기(M1-10)도 함께 있고, 위의 메시지들은 말풍선 옆 ⋮ 메뉴(수정·여기로 되감기·삭제). 메시지 그리기는 `message-item.tsx`.
 * 서버 컴포넌트(`/rooms/[id]/page.tsx`)가 저장된 메시지를 읽어 넘기고, 이후는 이 컴포넌트가 이어 그린다.
 * 다인캐(M3 묶음 A): 캐릭터가 2명 이상이면 입력칸 위 참여자 줄(`cast-bar.tsx`)에서 다음 화자·장면·이어 말하기를 고른다.
 * 입력칸이 비어 있을 때 버튼은 "이어 말하기"(캐릭터끼리 한 번 더 말함).
 */

export const MAX_MESSAGE_CHARS = 2000;
/** 같은 seq의 후보는 10개까지(DB 함수 begin_regenerate와 같다) */
export const MAX_VARIANTS = 10;

type Props = {
  roomId: string;
  initialMessages: ChatMessage[];
  characters: CastBarCharacter[];
  myName: string;
  myAvatarUrl: string | null;
  /** 인트로 마지막 seq. 이 seq 이하의 답은 다시 만들지 않는다 */
  introLastSeq: number;
  /** 좋아요한 답의 id(M1-18) */
  likedMessageIds?: string[];
  /** 이 방 기억 기록의 마지막 번호 — 새 기억 알림(M2-10)의 기준 */
  memorySince?: number;
  /** 내 말 뒤에 이어 말할 횟수(M3-3) */
  autoContinue?: number;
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
  autoContinue: initialAutoContinue = 0,
}: Props) {
  const multi = characters.length > 1;
  // 1:1이면 답장 칸을 처음부터 그 캐릭터 얼굴로. 다인캐는 서버가 고른 화자(data-meta)로 채운다
  const speakerId = multi ? null : (characters[0]?.id ?? null);
  const {
    messages,
    status,
    error,
    send,
    continueOnce,
    regenerate,
    selectVariant,
    edit,
    remove,
    rewind,
    stop,
  } = useRoomStream(roomId, initialMessages, speakerId);
  const [draft, setDraft] = useState("");
  // 다인캐: 장면 참여(M3-4), 다음 화자(M3-2), 이어 말하기 횟수(M3-3). 바꾸면 화면 먼저, 실패하면 되돌린다
  const [cast, setCast] = useState(characters);
  const [nextSpeakerId, setNextSpeakerId] = useState<string | null>(null);
  const [autoContinue, setAutoContinue] = useState(initialAutoContinue);
  const [castError, setCastError] = useState<string | null>(null);
  async function toggleScene(id: string, inScene: boolean) {
    const before = cast;
    setCastError(null);
    setCast((prev) => prev.map((c) => (c.id === id ? { ...c, inScene } : c)));
    if (!inScene && nextSpeakerId === id) setNextSpeakerId(null);
    const r = await setRoomScene(roomId, id, inScene);
    if (!r.ok) {
      setCast(before);
      setCastError(r.error);
    }
  }
  async function changeAutoContinue(n: number) {
    const before = autoContinue;
    setCastError(null);
    setAutoContinue(n);
    const r = await setRoomAutoContinue(roomId, n);
    if (!r.ok) {
      setAutoContinue(before);
      setCastError(r.error);
    }
  }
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
  // 입력이 비었으면 보내기 대신 이어 말하기(다인캐)
  const continueMode = multi && draft.trim() === "";

  // 새 메시지·새 글자가 오면 맨 아래로
  const lastContent = messages.at(-1)?.content;
  useEffect(() => {
    // 그리기가 끝난 다음 프레임에 (첫 화면에서도 맨 아래 대화부터 보이게)
    const frame = requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    return () => cancelAnimationFrame(frame);
  }, [messages.length, lastContent]);

  async function submit() {
    if (busy) return;
    const picked = nextSpeakerId;
    if (continueMode) {
      setNextSpeakerId(null);
      await continueOnce(picked);
      return;
    }
    if (!canSend) return;
    const content = draft.trim();
    setDraft("");
    setNextSpeakerId(null);
    const accepted = await send(content, {
      speakerId: picked,
      autoContinue: multi ? autoContinue : 0,
    });
    if (!accepted) {
      // 서버가 받지 않았으면 글·고른 화자를 되돌린다
      setDraft(content);
      setNextSpeakerId(picked);
    }
  }

  const speakerOf = (m: ChatMessage) => {
    if (m.role === "user") return { name: myName, avatarUrl: myAvatarUrl };
    const c = cast.find((x) => x.id === m.characterId);
    // 다인캐에서 화자가 정해지기 전(답 기다리는 중)
    if (!c && m.role === "character" && m.characterId === null)
      return { name: "…", avatarUrl: null };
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
        className="sticky bottom-0 flex flex-col gap-2 border-t bg-background py-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        {(error || castError) && (
          <p role="alert" className="text-sm text-destructive">
            {error ?? castError}
          </p>
        )}
        {multi && (
          <CastBar
            characters={cast}
            nextSpeakerId={nextSpeakerId}
            onPick={setNextSpeakerId}
            onToggleScene={(id, v) => void toggleScene(id, v)}
            autoContinue={autoContinue}
            onAutoContinue={(n) => void changeAutoContinue(n)}
            disabled={busy}
          />
        )}
        <div className="flex items-end gap-2">
          <Textarea
            aria-label="메시지"
            placeholder={
              nextSpeakerId
                ? `${cast.find((c) => c.id === nextSpeakerId)?.name ?? "캐릭터"}에게 말하기 (비우면 그 캐릭터가 이어 말해요)`
                : `${myName}(으)로 말하기`
            }
            title="Enter 보내기 · Shift+Enter 줄바꿈"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              // 한글 조합 중 Enter는 글자 확정이므로 보내지 않는다
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                // 빈 입력칸의 Enter로 이어 말하기가 되지 않게(버튼으로만)
                if (draft.trim() !== "") void submit();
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
          ) : continueMode ? (
            <Button
              type="submit"
              variant="outline"
              title="입력 없이 캐릭터가 이어서 말해요"
              disabled={busy}
            >
              이어 말하기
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
  return !m.id.startsWith("local-") && !m.id.startsWith("pending-reply");
}
