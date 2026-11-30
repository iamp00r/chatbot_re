"use client";

import { parseJsonEventStream, uiMessageChunkSchema, type UIMessageChunk } from "ai";
import { useCallback, useRef, useState } from "react";

/**
 * 채팅방 스트리밍 훅 (명세서 §5.2). `useChat` 대신 직접 만든다 — 메시지가 seq/variant 구조이고,
 * 다인캐(화자 여럿)·스와이프로 넓혀 가야 하기 때문이다.
 *
 * 흐름: 보내기 → 내 메시지와 빈 답장 칸을 바로 그림 → POST /api/rooms/:id/generate
 *  → 첫 이벤트 data-meta로 답장의 id·seq·화자를 받고 → text-delta를 이어 붙인다.
 * 중단: fetch를 끊는다(AbortController). 서버는 요청이 끊긴 것을 보고 생성을 멈추고 그때까지의 글을 저장한다.
 */

export type ChatMessage = {
  id: string;
  seq: number;
  role: "user" | "character" | "narrator" | "system";
  characterId: string | null;
  content: string;
  /** 답장 상태. 저장된 메시지는 undefined */
  status?: "waiting" | "streaming" | "stopped" | "error";
};

export type StreamStatus = "idle" | "waiting" | "streaming";

type Meta = { speakerId: string; seq: number; variant: number; messageId: string };

const PENDING_REPLY = "pending-reply";

export function useRoomStream(roomId: string, initial: ChatMessage[], speakerId: string | null) {
  const [messages, setMessages] = useState<ChatMessage[]>(initial);
  const [status, setStatus] = useState<StreamStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const replyIdRef = useRef<string>(PENDING_REPLY);

  const patchReply = useCallback((patch: (m: ChatMessage) => ChatMessage | null) => {
    setMessages((prev) =>
      prev.flatMap((m) => {
        if (m.id !== replyIdRef.current) return [m];
        const next = patch(m);
        return next ? [next] : [];
      }),
    );
  }, []);

  /** 보내기. 서버가 받지 않았으면(한도 초과 등) false → 입력칸에 글을 되돌린다 */
  const send = useCallback(
    async (content: string): Promise<boolean> => {
      if (abortRef.current) return false;
      const controller = new AbortController();
      abortRef.current = controller;
      setError(null);
      setStatus("waiting");

      const tempUserId = `local-${Date.now()}`;
      replyIdRef.current = PENDING_REPLY;
      setMessages((prev) => {
        const lastSeq = prev.at(-1)?.seq ?? 0;
        return [
          ...prev,
          { id: tempUserId, seq: lastSeq + 1, role: "user", characterId: null, content },
          {
            id: PENDING_REPLY,
            seq: lastSeq + 2,
            role: "character",
            characterId: speakerId,
            content: "",
            status: "waiting",
          },
        ];
      });

      const rollback = (message: string) => {
        setMessages((prev) => prev.filter((m) => m.id !== tempUserId && m.id !== PENDING_REPLY));
        setError(message);
      };

      try {
        const res = await fetch(`/api/rooms/${roomId}/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mode: "reply", userMessage: { content } }),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          const body = (await res.json().catch(() => null)) as {
            error?: { message?: string };
          } | null;
          rollback(body?.error?.message ?? "보내지 못했어요. 잠시 뒤 다시 시도하세요.");
          return false;
        }

        const reader = parseJsonEventStream({
          stream: res.body,
          schema: uiMessageChunkSchema,
        }).getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (!value.success) continue;
          handleChunk(value.value);
        }
        patchReply((m) => (m.status === "error" ? m : { ...m, status: undefined }));
        return true;
      } catch (err) {
        if (controller.signal.aborted) {
          // 중단: 받은 데까지는 서버가 저장한다. 한 글자도 없으면 서버도 저장하지 않으므로 지운다
          patchReply((m) => (m.content.trim() ? { ...m, status: "stopped" } : null));
          return true;
        }
        console.error("[chat] 스트림 오류", err);
        patchReply((m) => ({ ...m, content: "", status: "error" }));
        setError("연결이 끊겼어요. 새로고침하면 저장된 데까지 보여요.");
        return true;
      } finally {
        abortRef.current = null;
        setStatus("idle");
      }

      function handleChunk(chunk: UIMessageChunk) {
        switch (chunk.type) {
          case "data-meta": {
            const meta = chunk.data as Meta;
            const oldId = replyIdRef.current;
            replyIdRef.current = meta.messageId;
            setMessages((prev) =>
              prev.map((m) =>
                m.id === oldId
                  ? { ...m, id: meta.messageId, seq: meta.seq, characterId: meta.speakerId }
                  : m,
              ),
            );
            break;
          }
          case "text-delta":
            setStatus("streaming");
            patchReply((m) => ({ ...m, content: m.content + chunk.delta, status: "streaming" }));
            break;
          case "error":
            // 서버가 답장을 저장하지 않는다(오류로 끝남). 받은 글도 지운다
            patchReply((m) => ({ ...m, content: "", status: "error" }));
            setError(chunk.errorText || "답을 받지 못했어요. 잠시 뒤 다시 보내 주세요.");
            break;
        }
      }
    },
    [roomId, speakerId, patchReply],
  );

  const stop = useCallback(() => {
    abortRef.current?.abort();
  }, []);

  return { messages, status, error, send, stop };
}
