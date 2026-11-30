import { createUIMessageStream, createUIMessageStreamResponse, toUIMessageStream } from "ai";
import { after, type NextRequest } from "next/server";
import { z } from "zod";

import { getProfile, getSessionUser } from "@/lib/auth/dal";
import { checkLimits, dailyTokenLimit } from "@/lib/chat/limits";
import { buildChatPrompt, MAX_OUTPUT_TOKENS } from "@/lib/chat/prompt-builder";
import {
  beginTurn,
  getOwnedRoom,
  getTodayUsage,
  loadTurnContext,
  saveReply,
} from "@/lib/chat/turn";
import { LlmConfigError } from "@/lib/llm/config";
import { stream } from "@/lib/llm/gateway";
import { createClient } from "@/lib/supabase/server";

/**
 * 채팅 한 턴: 사용자 메시지 저장 → 프롬프트 조립 → 캐릭터 답장을 스트리밍 (명세서 §5.1, §9.1).
 *
 * 응답은 AI SDK의 UI 메시지 스트림(SSE). 첫 이벤트로 `data-meta`{speakerId, seq, variant, messageId}를
 * 보내고, 이어서 text-delta가 흐른다. 오류는 `{ error: { code, message } }` + 상태 코드.
 *
 * 답장 저장: 스트림이 끝나면(완료) 전체 텍스트를, 사용자가 중단하면(요청 끊김 → abort) 그때까지의 텍스트를
 * 예약해 둔 seq에 저장한다. 그다음 게이트웨이가 generation_logs를 남긴다(message_id 연결).
 *
 * M1-5 범위: mode=reply만. 이어 말하기·재생성(continue/regenerate), 기억 검색·추출, 모더레이션은 뒤 단계.
 */

export const maxDuration = 60;

const bodySchema = z.object({
  mode: z.literal("reply").default("reply"),
  userMessage: z.object({
    content: z
      .string()
      .transform((s) => s.replace(/\r\n?/g, "\n").trim())
      .refine((s) => s.length > 0, "메시지를 입력하세요.")
      .refine((s) => [...s].length <= 2000, "메시지는 2,000자까지예요."),
  }),
});

function fail(status: number, code: string, message: string) {
  return Response.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** HISTORY_TOKEN_BUDGET (기본 3000) */
function historyBudget(): number | undefined {
  const n = Number(process.env.HISTORY_TOKEN_BUDGET);
  return Number.isFinite(n) && n > 0 ? n : undefined;
}

export async function POST(request: NextRequest, ctx: RouteContext<"/api/rooms/[id]/generate">) {
  // 1. 인증 + 방 소유 확인
  const user = await getSessionUser();
  const profile = user ? await getProfile(user.id) : null;
  if (!user || !profile) return fail(401, "unauthorized", "로그인이 필요해요.");

  const { id } = await ctx.params;
  if (!z.uuid().safeParse(id).success) return fail(404, "not_found", "채팅방을 찾을 수 없어요.");

  let body: z.infer<typeof bodySchema>;
  try {
    const parsed = bodySchema.safeParse(await request.json());
    if (!parsed.success) {
      return fail(400, "bad_request", parsed.error.issues[0]?.message ?? "잘못된 요청이에요.");
    }
    body = parsed.data;
  } catch {
    return fail(400, "bad_request", "잘못된 요청이에요.");
  }

  const supabase = await createClient();
  const room = await getOwnedRoom(supabase, user.id, id);
  if (!room) return fail(404, "not_found", "채팅방을 찾을 수 없어요.");

  // 사용량 확인과 프롬프트 재료 읽기를 함께 (첫 토큰까지의 시간을 줄인다)
  const now = new Date();
  const [usage, turn] = await Promise.all([
    getTodayUsage(supabase, now),
    loadTurnContext(supabase, room, profile.nickname),
  ]);
  const limit = checkLimits(usage, now, dailyTokenLimit());
  if (!limit.ok) return fail(429, limit.code, limit.message);
  if (!turn) return fail(409, "no_character", "이 작품에 등장 캐릭터가 없어요.");

  // 2. 사용자 메시지 저장 + 답장 자리 예약
  let seqs: Awaited<ReturnType<typeof beginTurn>>;
  try {
    seqs = await beginTurn(supabase, room.id, body.userMessage.content);
  } catch (error) {
    console.error("[generate] begin_turn 실패", error);
    return fail(500, "save_failed", "메시지를 저장하지 못했어요. 잠시 뒤 다시 보내 주세요.");
  }

  // 5. 프롬프트 조립 (3. 화자 선택, 4. 기억 검색은 M2·M3)
  const history = [
    ...turn.history,
    {
      seq: seqs.userSeq ?? seqs.replySeq - 1,
      role: "user" as const,
      characterId: null,
      content: body.userMessage.content,
    },
  ];
  const prompt = buildChatPrompt({ ...turn, history, historyBudget: historyBudget() });
  const speakerId = turn.speaker.id;
  const replyId = crypto.randomUUID();
  const presentCharacterIds = [turn.speaker, ...(turn.others ?? [])].map((c) => c.id);

  // 6. LLM 스트리밍. 끝나거나 중단되면 답장을 저장하고 그 id로 로그를 남긴다
  let s: Awaited<ReturnType<typeof stream>>;
  try {
    s = await stream(
      { purpose: "chat", roomId: room.id, injectedMemoryIds: [], injectedEdgeIds: [] },
      {
        instructions: prompt.instructions,
        messages: prompt.messages,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        // 브라우저가 요청을 끊으면(중단 버튼·창 닫기) 생성도 멈춘다
        abortSignal: request.signal,
      },
      {
        onSettled: async ({ text, finishReason }) => {
          const content = text.trim();
          // 오류로 끝났거나 한 글자도 못 받았으면 답장을 남기지 않는다(예약한 seq는 비어 있게 된다)
          if (finishReason === "error" || content === "") return null;
          await saveReply(supabase, {
            id: replyId,
            roomId: room.id,
            seq: seqs.replySeq,
            characterId: speakerId,
            content,
            presentCharacterIds,
          });
          return replyId;
        },
      },
    );
  } catch (error) {
    // 모델 설정 문제(환경 변수 없음 등). 게이트웨이가 실패를 기록했다
    console.error("[generate] 스트림 시작 실패", error);
    const message =
      error instanceof LlmConfigError
        ? "채팅 모델 설정이 비어 있어요. 관리자에게 알려 주세요."
        : "답을 받지 못했어요. 잠시 뒤 다시 보내 주세요.";
    return fail(502, "llm_failed", message);
  }

  // 응답을 다 보낸 뒤에도 답장 저장·로그 기록이 끝날 때까지 함수가 살아 있게 한다
  after(() => s.logged);

  const uiStream = createUIMessageStream({
    execute({ writer }) {
      writer.write({
        type: "data-meta",
        data: { speakerId, seq: seqs.replySeq, variant: 0, messageId: replyId },
        transient: true,
      });
      writer.merge(
        toUIMessageStream({
          stream: s.result.stream,
          onError: () => "답을 받지 못했어요. 잠시 뒤 다시 보내 주세요.",
        }),
      );
    },
    onError: () => "답을 받지 못했어요. 잠시 뒤 다시 보내 주세요.",
  });

  return createUIMessageStreamResponse({
    stream: uiStream,
    headers: { "Cache-Control": "no-store" },
  });
}
