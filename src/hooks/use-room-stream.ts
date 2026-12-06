"use client";

import { parseJsonEventStream, uiMessageChunkSchema, type UIMessageChunk } from "ai";
import { useCallback, useRef, useState } from "react";

import {
  deleteRoomMessage,
  editRoomMessage,
  getSavedReply,
  rewindRoomTo,
  type LastReplyVariants,
} from "@/app/rooms/actions";
import { splitReplyState, type ReplyState } from "@/lib/chat/reply-state";
import { MAX_CHIME_INS } from "@/lib/chat/speaker";

/**
 * 채팅방 스트리밍 훅 (명세서 §5.2). `useChat` 대신 직접 만든다 — 메시지가 seq/variant 구조이고,
 * 다인캐(화자 여럿)·스와이프로 넓혀 가야 하기 때문이다.
 *
 * 보내기(M1-5): 내 메시지와 빈 답장 칸을 바로 그림 → POST /api/rooms/:id/generate {mode:"reply"}
 *  → 첫 이벤트 data-meta로 답장의 id·seq·variant·화자를 받고 → text-delta를 이어 붙인다.
 * 다시 생성(M1-7): 마지막 캐릭터 답 자리를 비우고 {mode:"regenerate"}로 같은 흐름. 끝나면 변형 목록에 더한다.
 *  중단했는데 한 글자도 없거나 오류면 원래 답으로 되돌린다(서버도 저장하지 않는다).
 * 고르기(M1-7): 화면을 먼저 바꾸고 POST /api/rooms/:id/messages/:seq/select. 실패하면 되돌린다.
 * 고치기(M1-8): 서버 액션 editRoomMessage가 저장하면 그 결과(정리된 글)로 바꾼다. "수정됨" 표시는 하지 않는다(검수).
 * 지우기(M1-8 검수에서 추가): 지금 보이는 답 하나만 지운다. 같은 seq에 남은 답이 대신 보이고, 없으면 그 자리를 뺀다.
 *  마지막 답이 바뀌면 그 후보 목록을 서버에서 받아 채운다.
 * 되감기(M1-9): rewindRoomTo가 그 seq 뒤를 지우면 목록에서 빼고, 새 마지막 답의 후보를 받아 채운다.
 * 끼어들기(M3 묶음 A 검수): 다인캐 방이면 답이 끝날 때마다 {mode:"continue", auto:true}를 보내고, 서버가 다른 캐릭터가
 *  끼어들지 정한다(내 메시지 하나에 최대 2번). 아무도 안 끼어들면 409 no_speaker로 조용히 멈춘다. 끼어들기 답장 칸은
 *  data-meta가 온 뒤에야 그린다(안 끼어들 때 빈 칸이 깜빡이지 않게). 중단을 누르면 남은 끼어들기도 하지 않는다.
 * 이어 말하기(M3-3): `continueOnce`는 입력 없이 한 번(입력칸이 빈 채 "이어 말하기"). 화자는 서버가 고른다.
 * 화자(M3-2): 답장 칸의 화자는 data-meta로 정해진다(그 전에는 대화 상대 얼굴로).
 * 중단: fetch를 끊는다(AbortController). 서버는 요청이 끊긴 것을 보고 생성을 멈추고 그때까지의 글을 저장한다.
 *  답이 빨리 끝나면 중단이 서버 생성보다 늦게 도착할 수 있어(M1-5 검수), 잠시 뒤 저장된 글을 읽어 화면을 맞춘다.
 */

export type Variant = { id: string; variant: number; content: string; state?: ReplyState | null };

export type ChatMessage = {
  id: string;
  seq: number;
  role: "user" | "character" | "narrator" | "system";
  characterId: string | null;
  /** 받는 중에는 모델이 보낸 글 그대로(맨 앞 <상태> 블록 포함), 끝나면 본문만 */
  content: string;
  /** 상태창(M2-19). 끝난 답에만. 받는 중에는 content에서 떼어 보여 준다 */
  state?: ReplyState | null;
  /** 같은 seq의 몇 번째 후보인지(0부터). 없으면 0 */
  variant?: number;
  /** 같은 seq의 후보 전체(variant 순). 마지막 캐릭터 답에만 채운다. 없으면 자기 하나 */
  variants?: Variant[];
  /** 답장 상태. 저장된 메시지는 undefined */
  status?: "waiting" | "streaming" | "stopped" | "error";
};

export type StreamStatus = "idle" | "waiting" | "streaming";

type Meta = {
  speakerId: string;
  seq: number;
  variant: number;
  messageId: string;
  /** 방금 저장한 내 메시지(reply만, M1-8) */
  userMessageId?: string | null;
  userSeq?: number | null;
};

/** 받기 전 답장 칸의 임시 id. 이어 말하기로 연달아 만들므로 매번 다른 값(`pending-reply-N`) */
const PENDING_REPLY = "pending-reply";
let pendingCount = 0;
const nextPendingId = () => `${PENDING_REPLY}-${++pendingCount}`;
/** 중단 뒤 저장된 답을 다시 읽기까지 기다리는 시간. 서버는 중단을 받으면 바로 저장·기록한다 */
const SYNC_AFTER_STOP_MS = 1500;

/** 메시지의 후보 목록(채워 둔 것이 없으면 자기 하나) */
export function variantsOf(m: ChatMessage): Variant[] {
  return m.variants ?? [{ id: m.id, variant: m.variant ?? 0, content: m.content, state: m.state }];
}

/** 저장이 끝난 답인지(받는 중·오류가 아님). 중단된 답도 저장돼 있다 */
export function isSettled(m: ChatMessage): boolean {
  return m.status === undefined || m.status === "stopped";
}

function withVariant(list: Variant[], v: Variant): Variant[] {
  return [...list.filter((x) => x.variant !== v.variant), v].sort((a, b) => a.variant - b.variant);
}

async function errorMessage(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
  return body?.error?.message ?? fallback;
}

/** 마지막 답의 후보 목록을 서버에서 받은 것으로 채운다(지우기·되감기 뒤) */
function withLastVariants(list: ChatMessage[], last: LastReplyVariants): ChatMessage[] {
  if (!last) return list;
  return list.map((m) =>
    m.seq === last.seq && m.role === "character" ? { ...m, variants: last.variants } : m,
  );
}

/** 보내기·이어 말하기 한 번의 결과 */
export type TurnOutcome = "rejected" | "done" | "aborted" | "failed";

export function useRoomStream(
  roomId: string,
  initial: ChatMessage[],
  speakerId: string | null,
  /** 다인캐 방: 답 뒤에 다른 캐릭터가 끼어들 수 있다 */
  multi = false,
) {
  const [messages, setMessages] = useState<ChatMessage[]>(initial);
  const [status, setStatus] = useState<StreamStatus>("idle");
  const [error, setError] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const replyIdRef = useRef<string>(PENDING_REPLY);
  // 보내는 중인 내 메시지의 임시 id. data-meta가 오면 DB id로 바꾼다(바로 고칠 수 있게)
  const tempUserIdRef = useRef<string | null>(null);
  // 지금 받고 있는 답장의 글(중단했을 때 한 글자라도 받았는지 보려고. state는 바로 읽을 수 없다)
  const replyTextRef = useRef("");
  // 고르기 요청은 순서대로 보낸다(빨리 여러 번 넘겨도 마지막에 고른 것이 저장되게)
  const selectChainRef = useRef<Promise<unknown>>(Promise.resolve());
  // 중단을 눌렀는지(남은 이어 말하기를 하지 않게)
  const stoppedRef = useRef(false);

  const patchReply = useCallback((patch: (m: ChatMessage) => ChatMessage | null) => {
    // 부른 순간의 답장 칸. 갱신 함수는 나중에(그리기 때) 돌아서, 그사이 다음 끼어들기가 replyIdRef를 바꿀 수 있다
    const id = replyIdRef.current;
    setMessages((prev) =>
      prev.flatMap((m) => {
        if (m.id !== id) return [m];
        const next = patch(m);
        return next ? [next] : [];
      }),
    );
  }, []);

  /**
   * 생성 요청 하나를 보내고 스트림을 읽는다. 결과:
   * - "rejected": 서버가 받지 않음(한도 초과 등, message 포함) — 아무것도 저장되지 않았다
   * - "done" | "aborted" | "failed": 스트림을 열었다. 답장 칸은 이미 고쳐 두었다
   */
  const run = useCallback(
    async (
      body: unknown,
      controller: AbortController,
    ): Promise<
      { kind: "rejected"; message: string; code?: string } | { kind: "done" | "aborted" | "failed" }
    > => {
      let failed = false;
      replyTextRef.current = "";
      try {
        const res = await fetch(`/api/rooms/${roomId}/generate`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!res.ok || !res.body) {
          const body = (await res.json().catch(() => null)) as {
            error?: { message?: string; code?: string };
          } | null;
          return {
            kind: "rejected",
            message: body?.error?.message ?? "보내지 못했어요. 잠시 뒤 다시 시도하세요.",
            code: body?.error?.code,
          };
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
        return { kind: failed ? "failed" : "done" };
      } catch (err) {
        if (controller.signal.aborted) return { kind: "aborted" };
        console.error("[chat] 스트림 오류", err);
        setError("연결이 끊겼어요. 새로고침하면 저장된 데까지 보여요.");
        return { kind: "failed" };
      }

      function handleChunk(chunk: UIMessageChunk) {
        switch (chunk.type) {
          case "data-meta": {
            const meta = chunk.data as Meta;
            const oldId = replyIdRef.current;
            const tempUserId = tempUserIdRef.current;
            replyIdRef.current = meta.messageId;
            setMessages((prev) => {
              // 끼어들기는 답장 칸을 미리 그리지 않는다 → 화자가 정해지면 그때 더한다
              if (!prev.some((m) => m.id === oldId)) {
                return [
                  ...prev,
                  {
                    id: meta.messageId,
                    seq: meta.seq,
                    variant: meta.variant,
                    role: "character",
                    characterId: meta.speakerId,
                    content: "",
                    variants: [],
                    status: "waiting",
                  },
                ];
              }
              return prev.map((m) =>
                m.id === tempUserId && meta.userMessageId
                  ? { ...m, id: meta.userMessageId, seq: meta.userSeq ?? m.seq }
                  : m.id === oldId
                    ? {
                        ...m,
                        id: meta.messageId,
                        seq: meta.seq,
                        variant: meta.variant,
                        characterId: meta.speakerId,
                      }
                    : m,
              );
            });
            break;
          }
          case "text-delta":
            replyTextRef.current += chunk.delta;
            setStatus("streaming");
            patchReply((m) => ({ ...m, content: m.content + chunk.delta, status: "streaming" }));
            break;
          case "error":
            // 서버가 답장을 저장하지 않는다(오류로 끝남)
            failed = true;
            setError(chunk.errorText || "답을 받지 못했어요. 잠시 뒤 다시 보내 주세요.");
            break;
        }
      }
    },
    [roomId, patchReply],
  );

  /** 끝난 답장 칸을 저장된 모양으로: 후보 목록에 자기를 더한다 */
  const settleReply = useCallback(
    (stopped: boolean) =>
      patchReply((m) => {
        // 상태창(M2-19): 받은 글에서 <상태> 블록을 떼어 서버가 저장한 모양과 같게
        const { state, body } = splitReplyState(m.content);
        const self = { id: m.id, variant: m.variant ?? 0, content: body, state };
        return {
          ...m,
          content: body,
          state,
          status: stopped ? "stopped" : undefined,
          variants: withVariant(m.variants ?? [], self),
        };
      }),
    [patchReply],
  );

  /**
   * 중단한 답을 저장된 모양으로 맞춘다. 서버가 이미 끝까지 만들었으면(finish_reason이 aborted가 아님)
   * 전체 글을 보여 주고 "중단됨"을 뗀다. 로그가 아직 없으면 글만 맞춘다.
   */
  const syncStopped = useCallback(
    (messageId: string) => {
      if (messageId.startsWith(PENDING_REPLY)) return;
      setTimeout(() => {
        getSavedReply(roomId, messageId)
          .then((saved) => {
            if (!saved) return;
            setMessages((prev) =>
              prev.map((m) => {
                if (m.id !== messageId || m.status !== "stopped") return m;
                const variant = m.variant ?? 0;
                return {
                  ...m,
                  content: saved.content,
                  state: saved.state,
                  status: saved.aborted === false ? undefined : "stopped",
                  variants: withVariant(m.variants ?? [], {
                    id: m.id,
                    variant,
                    content: saved.content,
                    state: saved.state,
                  }),
                };
              }),
            );
          })
          .catch(() => {
            // 못 읽어도 새로고침하면 저장된 글이 보인다
          });
      }, SYNC_AFTER_STOP_MS);
    },
    [roomId],
  );

  /**
   * 답장 칸 하나를 채운다(보내기·이어 말하기 공통). 칸은 호출한 쪽이 먼저 그려 두고 replyIdRef에 id를 둔다.
   * rejected면 칸을 지운다(보내기는 내 메시지도 함께 — 호출한 쪽이).
   */
  const fill = useCallback(
    async (body: unknown, controller: AbortController, quietCodes: string[] = []) => {
      const result = await run(body, controller);
      switch (result.kind) {
        case "rejected":
          patchReply(() => null);
          if (!result.code || !quietCodes.includes(result.code)) setError(result.message);
          break;
        case "done":
          settleReply(false);
          break;
        case "aborted":
          // 받은 데까지는 서버가 저장한다. 한 글자도 없으면 서버도 저장하지 않으므로 지운다
          if (replyTextRef.current.trim()) {
            settleReply(true);
            syncStopped(replyIdRef.current);
          } else patchReply(() => null);
          break;
        case "failed":
          patchReply((m) => ({ ...m, content: "", status: "error" }));
          break;
      }
      return result.kind;
    },
    [run, patchReply, settleReply, syncStopped],
  );

  /**
   * 입력 없이 캐릭터 한 명이 이어 말한다(같은 요청 안에서 abortRef는 호출한 쪽이 잡는다).
   * auto(끼어들기)면 답장 칸을 미리 그리지 않는다 — 아무도 안 끼어들 수 있어서.
   */
  const continueWith = useCallback(
    async (controller: AbortController, auto: boolean): Promise<TurnOutcome> => {
      const pendingId = nextPendingId();
      replyIdRef.current = pendingId;
      tempUserIdRef.current = null;
      if (!auto) {
        setMessages((prev) => [
          ...prev,
          {
            id: pendingId,
            seq: (prev.at(-1)?.seq ?? 0) + 1,
            role: "character",
            characterId: null,
            content: "",
            variants: [],
            status: "waiting",
          },
        ]);
      }
      // 이어 말할(끼어들) 캐릭터가 없으면(no_speaker) 조용히 끝낸다
      return fill({ mode: "continue", ...(auto ? { auto: true } : {}) }, controller, [
        "no_speaker",
      ]);
    },
    [fill],
  );

  /** 끼어들기(다인캐): 앞 답을 끝까지 받았으면 서버가 끼어들 캐릭터가 없다고 할 때까지(최대 2번) */
  const chimeIns = useCallback(
    async (last: TurnOutcome) => {
      if (!multi) return;
      for (let i = 0; i < MAX_CHIME_INS && last === "done"; i++) {
        if (stoppedRef.current) break;
        const next = new AbortController();
        abortRef.current = next;
        last = await continueWith(next, true);
      }
    },
    [multi, continueWith],
  );

  /** 보내기. 서버가 받지 않았으면(한도 초과 등) false → 입력칸에 글을 되돌린다 */
  const send = useCallback(
    async (content: string): Promise<boolean> => {
      if (abortRef.current) return false;
      const controller = new AbortController();
      abortRef.current = controller;
      stoppedRef.current = false;
      setError(null);
      setStatus("waiting");

      const tempUserId = `local-${Date.now()}`;
      const pendingId = nextPendingId();
      tempUserIdRef.current = tempUserId;
      replyIdRef.current = pendingId;
      setMessages((prev) => {
        const lastSeq = prev.at(-1)?.seq ?? 0;
        return [
          ...prev,
          { id: tempUserId, seq: lastSeq + 1, role: "user", characterId: null, content },
          {
            id: pendingId,
            seq: lastSeq + 2,
            role: "character",
            // 화자는 서버가 정한다(data-meta)
            characterId: speakerId,
            content: "",
            variants: [],
            status: "waiting",
          },
        ];
      });

      try {
        const kind = await fill({ mode: "reply", userMessage: { content } }, controller);
        if (kind === "rejected") {
          setMessages((prev) => prev.filter((m) => m.id !== tempUserId));
          return false;
        }
        await chimeIns(kind);
        return true;
      } finally {
        abortRef.current = null;
        setStatus("idle");
      }
    },
    [speakerId, fill, chimeIns],
  );

  /** 입력 없이 한 번 이어 말하기(M3-3). 화자는 서버가 고르고, 그 뒤 끼어들기도 같다 */
  const continueOnce = useCallback(async (): Promise<void> => {
    if (abortRef.current) return;
    const controller = new AbortController();
    abortRef.current = controller;
    stoppedRef.current = false;
    setError(null);
    setStatus("waiting");
    try {
      const kind = await continueWith(controller, false);
      if (kind === "rejected") setError("이어 말할 다른 캐릭터가 없어요.");
      else await chimeIns(kind);
    } finally {
      abortRef.current = null;
      setStatus("idle");
    }
  }, [continueWith, chimeIns]);

  /** 마지막 캐릭터 답 다시 만들기(M1-7). 되는지는 화면이 먼저 거르고, 최종 판단은 서버가 한다 */
  const regenerate = useCallback(async (): Promise<void> => {
    if (abortRef.current) return;
    const original = messages.at(-1);
    if (!original || original.role !== "character" || !isSettled(original)) return;
    const controller = new AbortController();
    abortRef.current = controller;
    setError(null);
    setStatus("waiting");

    const restore = () =>
      setMessages((prev) => prev.map((m) => (m.id === replyIdRef.current ? original : m)));

    const pendingId = nextPendingId();
    replyIdRef.current = pendingId;
    setMessages((prev) =>
      prev.map((m) =>
        m.id === original.id
          ? {
              ...original,
              id: pendingId,
              content: "",
              state: null,
              variants: variantsOf(original),
              status: "waiting",
            }
          : m,
      ),
    );

    try {
      const result = await run({ mode: "regenerate" }, controller);
      switch (result.kind) {
        case "rejected":
          restore();
          setError(result.message);
          break;
        case "done":
          settleReply(false);
          break;
        case "aborted":
          // 한 글자도 못 받았으면 서버도 저장하지 않는다 → 원래 답으로
          if (replyTextRef.current.trim()) {
            settleReply(true);
            syncStopped(replyIdRef.current);
          } else restore();
          break;
        case "failed":
          restore();
          break;
      }
    } finally {
      abortRef.current = null;
      setStatus("idle");
    }
  }, [messages, run, settleReply, syncStopped]);

  /** 마지막 캐릭터 답의 후보 고르기(M1-7) */
  const selectVariant = useCallback(
    (variant: number) => {
      if (abortRef.current) return;
      const last = messages.at(-1);
      if (!last || last.role !== "character" || !isSettled(last)) return;
      const list = variantsOf(last);
      const picked = list.find((v) => v.variant === variant);
      if (!picked || picked.variant === (last.variant ?? 0)) return;

      setError(null);
      const show = (v: Variant) =>
        setMessages((prev) =>
          prev.map((m) =>
            m.seq === last.seq && m.role === "character"
              ? {
                  ...m,
                  id: v.id,
                  variant: v.variant,
                  content: v.content,
                  state: v.state ?? null,
                  variants: list,
                  status: undefined,
                }
              : m,
          ),
        );
      const previous = list.find((v) => v.variant === (last.variant ?? 0)) ?? list[0];
      show(picked);

      selectChainRef.current = selectChainRef.current.then(async () => {
        try {
          const res = await fetch(`/api/rooms/${roomId}/messages/${last.seq}/select`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ variant: picked.variant }),
          });
          if (!res.ok) throw new Error(await errorMessage(res, "고르지 못했어요."));
        } catch (err) {
          show(previous);
          setError(err instanceof Error ? err.message : "고르지 못했어요.");
        }
      });
    },
    [messages, roomId],
  );

  /** 메시지 고치기(M1-8). 실패하면 사용자에게 보여 줄 문구, 성공하면 null */
  const edit = useCallback(
    async (messageId: string, content: string): Promise<string | null> => {
      if (abortRef.current) return "답을 받는 중에는 고칠 수 없어요.";
      const result = await editRoomMessage(roomId, messageId, content).catch(() => null);
      if (!result) return "고치지 못했어요. 잠시 뒤 다시 시도하세요.";
      if (!result.ok) return result.error;
      const saved = result.message;
      setMessages((prev) =>
        prev.map((m) =>
          m.id !== saved.id
            ? m
            : {
                ...m,
                content: saved.content,
                variants: m.variants?.map((v) =>
                  v.id === saved.id ? { ...v, content: saved.content } : v,
                ),
              },
        ),
      );
      return null;
    },
    [roomId],
  );

  /** 메시지 지우기. 실패하면 사용자에게 보여 줄 문구, 성공하면 null */
  const remove = useCallback(
    async (messageId: string): Promise<string | null> => {
      if (abortRef.current) return "답을 받는 중에는 지울 수 없어요.";
      const result = await deleteRoomMessage(roomId, messageId).catch(() => null);
      if (!result) return "지우지 못했어요. 잠시 뒤 다시 시도하세요.";
      if (!result.ok) return result.error;
      const { selected, lastVariants } = result;
      setMessages((prev) => {
        const target = prev.find((m) => m.id === messageId);
        if (!target) return prev;
        // 같은 seq에 남은 답이 있으면 그 답으로 바꾸고, 없으면 그 자리를 뺀다
        const rest = selected
          ? prev.map((m) =>
              m.id === messageId
                ? {
                    ...m,
                    id: selected.id,
                    variant: selected.variant,
                    content: selected.content,
                    state: m.variants?.find((v) => v.id === selected.id)?.state ?? null,
                    status: undefined,
                    variants: m.variants?.filter((v) => v.id !== messageId),
                  }
                : m,
            )
          : prev.filter((m) => m.seq !== target.seq);
        return withLastVariants(rest, lastVariants);
      });
      return null;
    },
    [roomId],
  );

  /** 되감기: 그 seq 뒤의 메시지를 모두 지운다. 실패하면 보여 줄 문구, 성공하면 null */
  const rewind = useCallback(
    async (seq: number): Promise<string | null> => {
      if (abortRef.current) return "답을 받는 중에는 되감을 수 없어요.";
      const result = await rewindRoomTo(roomId, seq).catch(() => null);
      if (!result) return "되감지 못했어요. 잠시 뒤 다시 시도하세요.";
      if (!result.ok) return result.error;
      setMessages((prev) =>
        withLastVariants(
          prev.filter((m) => m.seq <= seq),
          result.lastVariants,
        ),
      );
      return null;
    },
    [roomId],
  );

  const stop = useCallback(() => {
    stoppedRef.current = true;
    abortRef.current?.abort();
  }, []);

  return {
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
  };
}
