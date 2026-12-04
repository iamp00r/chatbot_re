import "server-only";

import { anthropic } from "@ai-sdk/anthropic";
import { deepseek } from "@ai-sdk/deepseek";
import { google } from "@ai-sdk/google";
import { openai } from "@ai-sdk/openai";
import {
  createProviderRegistry,
  generateText,
  NoObjectGeneratedError,
  Output,
  streamText,
  type LanguageModel,
  type LanguageModelUsage,
  type ModelMessage,
} from "ai";
import type { z } from "zod";

import {
  getModelId,
  parseModelId,
  type LogPurpose,
  type ModelId,
  type ModelPurpose,
} from "./config";
import { FAKE_MODEL_ID, isFakeLlmEnabled, isFakeModelId } from "./fake-flag";
import { fakeLogWriter } from "./fake-log";
import { dbLogWriter, safeWriteLog, type GenerationLogEntry, type LogWriter } from "./log";

/**
 * LLM 게이트웨이 (명세서 §3, §12). 앱의 모든 LLM 호출은 여기를 지난다.
 * - 모델 고르기: 용도(chat/extract/summarize) → 환경 변수 → registry
 * - 측정: 첫 토큰 시간(TTFT, 스트리밍만), 총 시간, 입력·출력·캐시 토큰
 * - 기록: 호출마다 `generation_logs` 한 행. **실패도 기록**한다.
 */

/** "공급사:모델명" → 모델. 공급사 패키지는 API 키를 호출 시점에 환경 변수에서 읽는다. */
const registry = createProviderRegistry({ google, deepseek, anthropic, openai });

export type CallContext = {
  /** 모델을 고를 용도. `logPurpose`가 없으면 로그에도 이 값이 남는다 */
  purpose: ModelPurpose;
  /** 로그에 남길 용도를 따로 정할 때 (예: 검수용 호출은 "test") */
  logPurpose?: LogPurpose;
  /** 호출한 사용자. 방을 지워도 사용량(일일 한도)이 이 사용자 몫으로 남는다(M1-11) */
  ownerId?: string | null;
  roomId?: string | null;
  messageId?: string | null;
  injectedMemoryIds?: string[];
  injectedEdgeIds?: string[];
  /** 검색 단서가 맞아 점수가 오른 기억 {기억 id: [단서…]} (M2-17) */
  injectedMemoryCues?: Record<string, string[]>;
  /**
   * 환경 변수 대신 이 모델을 부른다(모델 비교 M1-13처럼 여러 모델을 나란히 부를 때).
   * 형식은 `"공급사:모델명"`. E2E 가짜 모델이 켜져 있으면 그쪽이 우선이다.
   */
  useModel?: ModelId;
  /**
   * 테스트·평가용 주입. 운영 코드는 넘기지 않는다.
   * - model: 가짜 모델(`MockLanguageModelV4`) 등. 넘기면 환경 변수를 읽지 않는다
   * - modelId: 로그에 남길 모델 이름
   * - logWriter: 로그 저장 함수 (기본: DB)
   */
  model?: LanguageModel;
  modelId?: string;
  logWriter?: LogWriter;
};

export type PromptInput = {
  /** 시스템 지시문 (AI SDK v7에서 `system` → `instructions`로 이름이 바뀜) */
  instructions?: string;
  maxOutputTokens?: number;
  temperature?: number;
  /** 추론(thinking) 정도. 비우면 공급사 기본값. AI SDK가 공급사별 값으로 바꾼다 */
  reasoning?: ReasoningLevel;
  abortSignal?: AbortSignal;
} & ({ prompt: string; messages?: never } | { messages: ModelMessage[]; prompt?: never });

export type ReasoningLevel = NonNullable<Parameters<typeof streamText>[0]["reasoning"]>;

export type CallMetrics = {
  /** generation_logs 행 id. 저장에 실패하면 null */
  logId: string | null;
  modelId: string;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  ttftMs: number | null;
  totalMs: number;
  finishReason: string | null;
};

type ResolvedModel = { model: LanguageModel; modelId: string };

async function resolveModel(ctx: CallContext): Promise<ResolvedModel> {
  if (ctx.model) {
    return { model: ctx.model, modelId: ctx.modelId ?? modelLabel(ctx.model) };
  }
  // E2E 전용 가짜 모델(실제 공급사를 부르지 않는다). 운영에서는 이 환경 변수를 넣지 않는다.
  if (ctx.logPurpose === "draft" && isFakeLlmEnabled()) {
    const { fakeDraftModel } = await import("./fake");
    return { model: fakeDraftModel(), modelId: FAKE_MODEL_ID };
  }
  if (ctx.purpose === "chat" && isFakeLlmEnabled()) {
    const { fakeChatModel } = await import("./fake");
    // 고른 모델이 있으면 로그에 함께 남긴다(`fake:e2e@anthropic:…`) — E2E가 모델 선택이 끝까지 전달되는지 본다(M1-15)
    const modelId = ctx.useModel ? `${FAKE_MODEL_ID}@${ctx.useModel}` : FAKE_MODEL_ID;
    return { model: fakeChatModel(), modelId };
  }
  const modelId: ModelId = ctx.useModel ? parseModelId(ctx.useModel).id : getModelId(ctx.purpose);
  return { model: registry.languageModel(modelId), modelId };
}

/**
 * 로그 저장 함수. 테스트가 넣은 것 → E2E 가짜 모델이면 가짜 Supabase(`fake-log.ts`, DB가 없어서) → DB.
 */
function writerFor(ctx: CallContext, modelId: string): LogWriter {
  if (ctx.logWriter) return ctx.logWriter;
  return isFakeModelId(modelId) ? fakeLogWriter : dbLogWriter;
}

function modelLabel(model: LanguageModel): string {
  if (typeof model === "string") return model;
  return `${model.provider}:${model.modelId}`;
}

/** 로그에 남길 프롬프트: 모델에 실제로 보낸 내용 */
function promptForLog(input: PromptInput, extra?: Record<string, unknown>) {
  return {
    instructions: input.instructions ?? null,
    ...(input.messages ? { messages: input.messages } : { prompt: input.prompt }),
    // 준 랜덤 정도(M1-17). 주지 않았으면(모델 기본값) 남기지 않는다
    ...(input.temperature !== undefined ? { temperature: input.temperature } : {}),
    ...extra,
  };
}

function pickPrompt(input: PromptInput) {
  return input.messages ? { messages: input.messages } : { prompt: input.prompt as string };
}

export function usageToTokens(usage: LanguageModelUsage | undefined) {
  return {
    inputTokens: usage?.inputTokens ?? null,
    outputTokens: usage?.outputTokens ?? null,
    cachedTokens: usage?.inputTokenDetails?.cacheReadTokens ?? null,
  };
}

const MAX_ERROR_LENGTH = 2000;

/** 오류를 로그용 문자열로. 길면 자른다. (공급사 오류 메시지에는 키가 담기지 않는다) */
export function errorToText(error: unknown): string {
  let text: string;
  if (error instanceof Error) text = `${error.name}: ${error.message}`;
  else if (typeof error === "string") text = error;
  else {
    try {
      text = JSON.stringify(error);
    } catch {
      text = String(error);
    }
  }
  return text.length > MAX_ERROR_LENGTH ? `${text.slice(0, MAX_ERROR_LENGTH)}…` : text;
}

function baseEntry(ctx: CallContext, modelId: string, prompt: unknown) {
  return {
    purpose: ctx.logPurpose ?? ctx.purpose,
    model: modelId,
    prompt,
    ownerId: ctx.ownerId ?? null,
    roomId: ctx.roomId ?? null,
    messageId: ctx.messageId ?? null,
    injectedMemoryIds: ctx.injectedMemoryIds ?? [],
    injectedEdgeIds: ctx.injectedEdgeIds ?? [],
    injectedMemoryCues: ctx.injectedMemoryCues ?? null,
  } satisfies Partial<GenerationLogEntry>;
}

const EMPTY_TOKENS = { inputTokens: null, outputTokens: null, cachedTokens: null };

/** 모델 고르기에 실패해도(환경 변수 없음 등) 실패를 기록하고 오류를 그대로 던진다. */
async function resolveOrLog(ctx: CallContext, prompt: unknown): Promise<ResolvedModel> {
  try {
    return await resolveModel(ctx);
  } catch (error) {
    await safeWriteLog(ctx.logWriter ?? dbLogWriter, {
      ...baseEntry(ctx, ctx.modelId ?? ctx.useModel ?? `(미설정:${ctx.purpose})`, prompt),
      ...EMPTY_TOKENS,
      ttftMs: null,
      totalMs: 0,
      finishReason: null,
      error: errorToText(error),
    });
    throw error;
  }
}

// ─────────────────────────── 일반 생성 ───────────────────────────

export type GenerateResult = { text: string; metrics: CallMetrics };

/** 텍스트를 한 번에 받는다 (요약 등). 실패하면 기록 후 오류를 던진다. */
export async function generate(ctx: CallContext, input: PromptInput): Promise<GenerateResult> {
  const prompt = promptForLog(input);
  const { model, modelId } = await resolveOrLog(ctx, prompt);
  const writer = writerFor(ctx, modelId);
  const started = performance.now();
  try {
    const result = await generateText({
      model,
      instructions: input.instructions,
      ...pickPrompt(input),
      maxOutputTokens: input.maxOutputTokens,
      temperature: input.temperature,
      reasoning: input.reasoning,
      abortSignal: input.abortSignal,
    });
    const totalMs = Math.round(performance.now() - started);
    const tokens = usageToTokens(result.totalUsage);
    const finishReason = result.finishReason ?? null;
    const logId = await safeWriteLog(writer, {
      ...baseEntry(ctx, modelId, prompt),
      ...tokens,
      ttftMs: null,
      totalMs,
      finishReason,
      error: null,
    });
    return {
      text: result.text,
      metrics: { logId, modelId, ...tokens, ttftMs: null, totalMs, finishReason },
    };
  } catch (error) {
    await safeWriteLog(writer, {
      ...baseEntry(ctx, modelId, prompt),
      ...EMPTY_TOKENS,
      ttftMs: null,
      totalMs: Math.round(performance.now() - started),
      finishReason: null,
      error: errorToText(error),
    });
    throw error;
  }
}

// ─────────────────────────── 구조화 출력 ───────────────────────────

export type StructuredInput<T> = PromptInput & {
  schema: z.ZodType<T>;
  /** 로그에서 어떤 스키마였는지 알아보기 위한 이름 (예: "extract_ops_v2") */
  schemaName: string;
};

export type StructuredResult<T> = { object: T; metrics: CallMetrics };

/**
 * JSON을 받아 Zod 스키마로 검증한다 (기억 추출 등).
 * 모델이 스키마에 맞지 않는 값을 내면 AI SDK가 오류를 던지고, 그 실패도 기록한다.
 */
export async function generateStructured<T>(
  ctx: CallContext,
  input: StructuredInput<T>,
): Promise<StructuredResult<T>> {
  const prompt = promptForLog(input, { schema: input.schemaName });
  const { model, modelId } = await resolveOrLog(ctx, prompt);
  const writer = writerFor(ctx, modelId);
  const started = performance.now();
  // 응답은 왔는데 스키마 검증만 실패한 경우에도 토큰 수를 남기기 위해 밖에 둔다
  let tokens: ReturnType<typeof usageToTokens> = EMPTY_TOKENS;
  let finishReason: string | null = null;
  try {
    const result = await generateText({
      model,
      instructions: input.instructions,
      ...pickPrompt(input),
      output: Output.object({ schema: input.schema, name: input.schemaName }),
      maxOutputTokens: input.maxOutputTokens,
      temperature: input.temperature,
      reasoning: input.reasoning,
      abortSignal: input.abortSignal,
    });
    tokens = usageToTokens(result.totalUsage);
    finishReason = result.finishReason ?? null;
    const object = result.output as T; // 접근 시 파싱·검증, 실패하면 throw
    const totalMs = Math.round(performance.now() - started);
    const logId = await safeWriteLog(writer, {
      ...baseEntry(ctx, modelId, prompt),
      ...tokens,
      ttftMs: null,
      totalMs,
      finishReason,
      error: null,
    });
    return { object, metrics: { logId, modelId, ...tokens, ttftMs: null, totalMs, finishReason } };
  } catch (error) {
    // v7은 스키마 검증 실패를 generateText 안에서 NoObjectGeneratedError로 던진다. 오류에 담긴 토큰 수를 쓴다.
    if (NoObjectGeneratedError.isInstance(error)) {
      tokens = usageToTokens(error.usage);
      finishReason = error.finishReason ?? null;
    }
    await safeWriteLog(writer, {
      ...baseEntry(ctx, modelId, prompt),
      ...tokens,
      ttftMs: null,
      totalMs: Math.round(performance.now() - started),
      finishReason,
      error: errorToText(error),
    });
    throw error;
  }
}

// ─────────────────────────── 스트리밍 ───────────────────────────

export type StreamResult = {
  /** AI SDK의 streamText 결과. `toUIMessageStreamResponse()` 등으로 그대로 응답한다 */
  result: ReturnType<typeof streamText>;
  /**
   * 로그 저장이 끝나면 풀리는 Promise (행 id 또는 null). 거부되지 않는다.
   * 라우트 핸들러에서는 `after(() => stream.logged)`로 응답 후에도 저장을 기다리게 한다.
   */
  logged: Promise<CallMetrics>;
  modelId: string;
};

/** 스트림이 끝났을 때(완료·오류·중단)의 결과. `text`는 그때까지 받은 글자 전부 */
export type StreamOutcome = {
  text: string;
  finishReason: string | null;
  error: string | null;
};

export type StreamOptions = {
  /**
   * 스트림이 끝나면 로그를 남기기 **전에** 한 번 불린다(완료·오류·중단 모두).
   * 채팅 답장 저장처럼 결과를 DB에 넣고, 그 메시지 id를 돌려주면 로그의 `message_id`로 남는다
   * (`generation_logs.message_id`는 messages를 가리키는 FK라 메시지가 먼저 있어야 한다).
   * 던진 오류는 서버 로그에만 남기고 기록은 계속한다.
   */
  onSettled?: (outcome: StreamOutcome) => Promise<string | null | void>;
};

/**
 * 채팅 응답처럼 토큰을 흘려보낸다. 끝(onEnd)·오류(onError)·중단(onAbort) 중 먼저 온 하나만 기록한다.
 * 스트림을 끝까지 읽어야(또는 consumeStream) 기록된다.
 */
export async function stream(
  ctx: CallContext,
  input: PromptInput,
  options: StreamOptions = {},
): Promise<StreamResult> {
  const prompt = promptForLog(input);
  const { model, modelId } = await resolveOrLog(ctx, prompt);
  const writer = writerFor(ctx, modelId);
  const started = performance.now();
  let ttftMs: number | null = null;
  let text = "";
  let done = false;
  let resolveLogged!: (m: CallMetrics) => void;
  const logged = new Promise<CallMetrics>((resolve) => (resolveLogged = resolve));

  const finish = async (
    tokens: ReturnType<typeof usageToTokens>,
    finishReason: string | null,
    error: string | null,
  ) => {
    if (done) return;
    done = true;
    const totalMs = Math.round(performance.now() - started);
    let messageId = ctx.messageId ?? null;
    if (options.onSettled) {
      try {
        const settledId = await options.onSettled({ text, finishReason, error });
        if (settledId !== undefined) messageId = settledId;
      } catch (settleError) {
        console.error("[llm] 스트림 결과 처리(onSettled) 실패", settleError);
        messageId = null; // 메시지가 저장되지 않았을 수 있으므로 FK 오류를 피한다
      }
    }
    const logId = await safeWriteLog(writer, {
      ...baseEntry(ctx, modelId, prompt),
      messageId,
      ...tokens,
      ttftMs,
      totalMs,
      finishReason,
      error,
    });
    resolveLogged({ logId, modelId, ...tokens, ttftMs, totalMs, finishReason });
  };

  const result = streamText({
    model,
    instructions: input.instructions,
    ...pickPrompt(input),
    maxOutputTokens: input.maxOutputTokens,
    temperature: input.temperature,
    reasoning: input.reasoning,
    abortSignal: input.abortSignal,
    onChunk: ({ chunk }) => {
      // TTFT = 요청 시작 → 첫 글자(text-delta)
      if (chunk.type === "text-delta") {
        if (ttftMs === null) ttftMs = Math.round(performance.now() - started);
        text += chunk.text;
      }
    },
    onEnd: async (event) => {
      await finish(usageToTokens(event.totalUsage), event.finishReason ?? null, null);
    },
    onError: async ({ error }) => {
      await finish(EMPTY_TOKENS, "error", errorToText(error));
    },
    onAbort: async () => {
      await finish(EMPTY_TOKENS, "aborted", "aborted: 사용자가 생성을 중단함");
    },
  });

  return { result, logged, modelId };
}
