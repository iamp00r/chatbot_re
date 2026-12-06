import { createUIMessageStream, createUIMessageStreamResponse, toUIMessageStream } from "ai";
import { after, type NextRequest } from "next/server";
import { z } from "zod";

import { getProfile, getSessionUser } from "@/lib/auth/dal";
import { checkLimits, dailyTokenLimit } from "@/lib/chat/limits";
import { seededRandom, styleForStorage } from "@/lib/chat/explore";
import { roomChatModel } from "@/lib/chat/models";
import { NO_PREFERENCES, replyStyleFor } from "@/lib/chat/preferences";
import { buildChatPrompt, CHAT_REASONING, MAX_OUTPUT_TOKENS } from "@/lib/chat/prompt-builder";
import { splitReplyState } from "@/lib/chat/reply-state";
import { decideChimeIn, selectSpeaker } from "@/lib/chat/speaker";
import {
  beginRegenerate,
  beginTurn,
  getOwnedRoom,
  getTodayUsage,
  loadMemorySource,
  loadPreferences,
  loadTurnContext,
  saveReply,
  TurnRuleError,
} from "@/lib/chat/turn";
import { LlmConfigError } from "@/lib/llm/config";
import { isFakeLlmEnabled } from "@/lib/llm/fake-flag";
import { stream } from "@/lib/llm/gateway";
import {
  cueHitsOf,
  EMPTY_RETRIEVAL,
  formatMemoryBlock,
  retrieveMemories,
  type MemorySource,
} from "@/lib/memory/retrieve";
import { extractMemoriesAfterTurn } from "@/lib/memory/run";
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
 * mode
 * - reply(M1-5): 사용자 메시지를 저장하고 다음 seq에 답한다.
 * - regenerate(M1-7): 마지막 캐릭터 답을 다시 만든다. 같은 seq의 다음 variant로 저장하고 선택을 옮긴다.
 *   프롬프트에는 그 seq 앞까지만 넣는다(다시 만들 답과 그 이전 변형은 보지 않는다).
 * 모델: 방이 고른 모델(`rooms.chat_model`, M1-15), 없으면 기본 모델. 로그(`generation_logs.model`)에 그대로 남는다.
 * 선호(M1-16): 사용자 반응 기록에서 잡은 목표 길이·지문 말투·대사 형식을 넛지에 넣는다("내 취향"에서 끄면 기본값).
 *   다시 생성한 후보는 길이·전개 속도·묘사/대사 비율을 각각 무작위로 준다(탐색, M1-17).
 *   준 값은 답의 `target_chars`·`style`에 남고, 고른 답 기록(begin_turn)이 후보별 값을 모아 선호를 옮긴다.
 * 기억 추출(M2 묶음 A): 답을 저장했으면 응답 뒤(`after`)에 추출 작업을 확인·실행한다(6메시지마다, `src/lib/memory/`).
 * 기억 사용(M2 묶음 B): 줄거리 요약 + 화자가 아는 기억을 점수순으로 예산 안에서 골라 프롬프트에 넣고,
 *   넣은 기억·관계 id를 generation_logs에 남긴다(프롬프트 대화 상자의 "이번 답에 쓰인 기억", M2-11).
 * - continue(M3-3): 사용자 메시지 없이 다음 seq에 캐릭터가 이어 말한다. 방금 말한 캐릭터는 고르지 않는다.
 *   입력칸이 빈 채 "이어 말하기"를 누르면 보낸다. 이어 말할 캐릭터가 없으면 409 no_speaker.
 *   `auto: true`(끼어들기): 답이 끝날 때마다 화면이 보내고, 서버가 `decideChimeIn`으로 끼어들 캐릭터를 정한다.
 *   아무도 끼어들지 않으면 409 no_speaker(화면은 조용히 멈춤). 내 메시지 하나에 최대 MAX_CHIME_INS번.
 * 화자(M3-2): reply·continue는 장면에 있는 캐릭터 중 `selectSpeaker`(부른 이름 > 수다 정도 가중 랜덤),
 *   regenerate는 원래 답한 캐릭터. 답의 present_character_ids = 지금 장면에 있는 캐릭터(M3-4).
 *   화자를 직접 고르는 화면은 몰입을 깬다고 뺐다(2026-12-06 검수).
 * 모더레이션은 뒤 단계(M3 묶음 C).
 */

export const maxDuration = 60;

const bodySchema = z.preprocess(
  // mode를 빼고 보내면 reply(M1-5 요청 모양 그대로)
  (v) => (v && typeof v === "object" && !("mode" in v) ? { ...v, mode: "reply" } : v),
  z.discriminatedUnion("mode", [
    z.object({
      mode: z.literal("reply"),
      userMessage: z.object({
        content: z
          .string()
          .transform((s) => s.replace(/\r\n?/g, "\n").trim())
          .refine((s) => s.length > 0, "메시지를 입력하세요.")
          .refine((s) => [...s].length <= 2000, "메시지는 2,000자까지예요."),
      }),
    }),
    z.object({ mode: z.literal("regenerate") }),
    /** auto: 답 뒤 끼어들기(서버가 끼어들지 정함). 없으면 "이어 말하기" 버튼 */
    z.object({ mode: z.literal("continue"), auto: z.boolean().optional() }),
  ]),
);

const RULE_STATUS = { not_found: 404, not_regenerable: 409, variant_limit: 409 } as const;

function fail(status: number, code: string, message: string) {
  return Response.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

/** MEMORY_TOKEN_BUDGET (기본 1200, 명세 §8) */
function memoryBudget(): number | undefined {
  const n = Number(process.env.MEMORY_TOKEN_BUDGET);
  return Number.isFinite(n) && n > 0 ? n : undefined;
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
  // 선호(M1-16): 다시 생성은 새 기록이 생기지 않으니 함께 읽는다. 보내기는 begin_turn이 방금 남긴
  // 고른 답·OOC 기록까지 반영해야 하므로 그 뒤에 읽는다(검수에서 한 턴 늦게 반영되던 문제)
  const earlyPrefs =
    body.mode === "regenerate" ? loadPreferences(supabase, user.id, room.id) : null;
  earlyPrefs?.catch(() => {}); // 아래에서 먼저 응답하고 끝나도 처리 안 된 거부로 남지 않게
  const [usage, turn] = await Promise.all([
    getTodayUsage(supabase, now),
    loadTurnContext(supabase, room, profile.nickname),
  ]);
  const limit = checkLimits(usage, now, dailyTokenLimit());
  if (!limit.ok) return fail(429, limit.code, limit.message);
  if (!turn) return fail(409, "no_character", "이 작품에 등장 캐릭터가 없어요.");

  // 2. 화자 고르기(reply·continue). 자리를 예약하기 전에 정한다 — 이어 말할 캐릭터가 없으면 빈 자리를 남기지 않게
  const inScene = turn.cast.filter((c) => c.inScene);
  const lastMessage = turn.history.at(-1);
  const lastSpeakerId =
    [...turn.history].reverse().find((m) => m.role === "character")?.characterId ?? null;
  let chosenId: string | null = null;
  const candidates = inScene.map((c) => ({
    id: c.id,
    name: c.name,
    talkativeness: c.talkativeness,
  }));
  const random = isFakeLlmEnabled() ? seededRandom(`e2e:${turn.history.length}`) : undefined;
  if (body.mode === "continue" && body.auto) {
    // 끼어들기: 바로 앞이 캐릭터 답일 때만. 이번 차례 = 내 마지막 메시지 뒤의 캐릭터 답들
    const lastUserIndex = turn.history.findLastIndex((m) => m.role === "user");
    const choice =
      lastMessage?.role === "character" && lastMessage.characterId
        ? decideChimeIn({
            candidates,
            lastReply: { speakerId: lastMessage.characterId, text: lastMessage.content },
            spokeThisTurn: turn.history
              .slice(lastUserIndex + 1)
              .filter((m) => m.role === "character" && m.characterId)
              .map((m) => m.characterId as string),
            userText: lastUserIndex >= 0 ? turn.history[lastUserIndex].content : "",
            random,
          })
        : null;
    if (!choice) return fail(409, "no_speaker", "끼어들 캐릭터가 없어요.");
    chosenId = choice.id;
  } else if (body.mode !== "regenerate") {
    const choice = selectSpeaker({
      candidates,
      text: body.mode === "reply" ? body.userMessage.content : (lastMessage?.content ?? ""),
      // 이어 말하기는 바로 앞 메시지가 캐릭터일 때만 그 캐릭터를 뺀다(내 메시지 뒤라면 누구든)
      lastSpeakerId:
        body.mode === "continue"
          ? lastMessage?.role === "character"
            ? lastMessage.characterId
            : null
          : lastSpeakerId,
      continuing: body.mode === "continue",
      random,
    });
    if (!choice) return fail(409, "no_speaker", "이어 말할 다른 캐릭터가 없어요.");
    chosenId = choice.id;
  }

  // 3. 답장 자리 정하기
  //  - reply: 사용자 메시지 저장 + 다음 seq 예약
  //  - continue: 다음 seq만 예약(begin_turn에 내용 없이)
  //  - regenerate: 마지막 캐릭터 답의 seq와 다음 variant(인트로·10개 한도는 DB 함수가 거른다)
  let target: { seq: number; variant: number; characterId: string | null };
  let history = turn.history;
  // 방금 저장한 내 메시지(reply만). data-meta로 알려 줘 화면이 바로 고칠 수 있게 한다(M1-8)
  let userMessage: { id: string | null; seq: number | null } = { id: null, seq: null };
  try {
    if (body.mode === "reply") {
      const seqs = await beginTurn(supabase, room.id, body.userMessage.content);
      target = { seq: seqs.replySeq, variant: 0, characterId: chosenId };
      userMessage = { id: seqs.userMessageId, seq: seqs.userSeq };
      history = [
        ...turn.history,
        {
          seq: seqs.userSeq ?? seqs.replySeq - 1,
          role: "user" as const,
          characterId: null,
          content: body.userMessage.content,
        },
      ];
    } else if (body.mode === "continue") {
      const seqs = await beginTurn(supabase, room.id, null);
      target = { seq: seqs.replySeq, variant: 0, characterId: chosenId };
    } else {
      target = await beginRegenerate(supabase, room.id);
      history = turn.history.filter((m) => m.seq < target.seq);
    }
  } catch (error) {
    if (error instanceof TurnRuleError)
      return fail(RULE_STATUS[error.code], error.code, error.message);
    console.error(`[generate] ${body.mode} 시작 실패`, error);
    return fail(
      500,
      "save_failed",
      body.mode === "regenerate"
        ? "다시 만들지 못했어요. 잠시 뒤 다시 시도하세요."
        : "메시지를 저장하지 못했어요. 잠시 뒤 다시 보내 주세요.",
    );
  }

  // 화자와 나머지 참여자(자리에 없는 캐릭터도 프롬프트 소개에는 "자리에 없음"으로 남긴다)
  const speaker = turn.cast.find((c) => c.id === target.characterId) ?? turn.speaker;
  const others = turn.cast.filter((c) => c.id !== speaker.id);

  // 4. 기억 검색 재료(M2-5)는 선호와 함께 읽는다. 못 읽으면 기억 없이 답한다
  const memorySourcePromise: Promise<MemorySource | null> = loadMemorySource(
    supabase,
    room.id,
    speaker.id,
  ).catch(() => null);
  let prefs: Awaited<ReturnType<typeof loadPreferences>>;
  try {
    prefs = await (earlyPrefs ?? loadPreferences(supabase, user.id, room.id));
  } catch (error) {
    // 선호를 못 읽어도 답은 한다(기본값). 사용자 메시지는 이미 저장됐다
    console.error("[generate] 선호 읽기 실패", error);
    prefs = { enabled: false, learned: NO_PREFERENCES };
  }

  // 첫 답은 배운 기본값, 다시 생성은 길이·전개·대사 비율을 각각 무작위로(M1-17). 선호를 끄면 늘 기본값.
  // 난수는 (방, 자리, 후보 번호)로 정한다. E2E 가짜 모델에서는 방 id를 빼 실행마다 같은 후보가 나오게 한다
  const learned = prefs.learned;
  const useModel = roomChatModel(room.chatModel);
  const seed = `${isFakeLlmEnabled() ? "e2e" : room.id}:${target.seq}:${target.variant}`;
  const style = replyStyleFor(learned, target.variant, {
    enabled: prefs.enabled,
    random: seededRandom(seed),
  });
  const targetChars = style.targetChars;

  // 4. 기억 검색: 화자가 아는 기억을 점수순으로 예산 안에서(LLM 호출 없음)
  const memorySource = await memorySourcePromise;
  const lastUser = [...history].reverse().find((m) => m.role === "user");
  const retrieval = memorySource
    ? retrieveMemories({
        source: memorySource,
        recentTexts: history.map((m) => m.content),
        userInput: lastUser?.content ?? "",
        currentSeq: target.seq,
        budget: memoryBudget(),
      })
    : EMPTY_RETRIEVAL;
  const memoryBlock = memorySource
    ? formatMemoryBlock(retrieval, memorySource, speaker.name)
    : null;

  // 5. 프롬프트 조립
  const prompt = buildChatPrompt({
    ...turn,
    speaker,
    others,
    history,
    historyBudget: historyBudget(),
    preferences: {
      targetChars,
      narration: learned.narration,
      dialogueVotes: learned.dialogueVotes,
      pace: style.pace,
      dialogue: style.dialogue,
    },
    // 말투 고정 한 줄(M2-20 대신 채택, 평가 v2: 페르소나 C 67% → 89%, 명세 §11)
    memory: { summary: memorySource?.summary, block: memoryBlock, anchor: true },
  });
  const speakerId = speaker.id;
  const replyId = crypto.randomUUID();
  // 지금 장면에 있는 캐릭터(id 순, begin_turn과 같은 모양). 다시 생성한 화자가 지금 빠져 있어도 화자는 넣는다
  const presentCharacterIds = [...new Set([...inScene.map((c) => c.id), speaker.id])].sort();

  // 6. LLM 스트리밍. 끝나거나 중단되면 답장을 저장하고 그 id로 로그를 남긴다
  let replySaved = false;
  let s: Awaited<ReturnType<typeof stream>>;
  try {
    s = await stream(
      {
        purpose: "chat",
        ownerId: user.id,
        roomId: room.id,
        injectedMemoryIds: retrieval.memories.map((m) => m.id),
        injectedEdgeIds: retrieval.edges.map((e) => e.id),
        injectedMemoryCues: cueHitsOf(retrieval),
        // 방이 고른 모델(M1-15). 허용 목록 밖이거나 비어 있으면 undefined → 기본 모델(LLM_CHAT_MODEL).
        // 매 턴 방에서 새로 읽으므로 대화 도중 바꾸면 다음 답(다시 생성 포함)부터 새 모델이 쓴다
        useModel,
      },
      {
        instructions: prompt.instructions,
        messages: prompt.messages,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        reasoning: CHAT_REASONING,
        // 브라우저가 요청을 끊으면(중단 버튼·창 닫기) 생성도 멈춘다
        abortSignal: request.signal,
      },
      {
        onSettled: async ({ text, finishReason }) => {
          // 상태창(M2-19): 맨 앞의 <상태> 블록을 떼어 따로 저장한다. 못 읽으면 글 전체가 본문
          const { state, body: content } = splitReplyState(text);
          // 오류로 끝났거나 본문을 한 글자도 못 받았으면 답장을 남기지 않는다(예약한 seq는 비어 있게 된다)
          if (finishReason === "error" || content === "") return null;
          await saveReply(supabase, {
            id: replyId,
            roomId: room.id,
            seq: target.seq,
            variant: target.variant,
            characterId: speakerId,
            content,
            presentCharacterIds,
            targetChars,
            style: prefs.enabled ? styleForStorage(style) : null,
            state,
          });
          replySaved = true;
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

  // 응답을 다 보낸 뒤에도 답장 저장·로그 기록이 끝날 때까지 함수가 살아 있게 한다.
  // 8. 답을 저장했으면 기억 추출(6메시지마다, M2-2·3). 응답을 늦추지 않는다
  after(async () => {
    await s.logged;
    if (replySaved) await extractMemoriesAfterTurn(room.id);
  });

  const uiStream = createUIMessageStream({
    execute({ writer }) {
      writer.write({
        type: "data-meta",
        data: {
          speakerId,
          seq: target.seq,
          variant: target.variant,
          messageId: replyId,
          userMessageId: userMessage.id,
          userSeq: userMessage.seq,
        },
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
