import "server-only";

import { getDb } from "@/lib/db/client";
import { generationLogs } from "@/lib/db/schema";

import type { LogPurpose } from "./config";

/**
 * `generation_logs` 한 행 (명세서 §4.2, §12). 모든 LLM 호출은 성공·실패와 상관없이 한 행을 남긴다.
 * 이 테이블은 사용자에게 읽기만 허용되므로(RLS), 쓰기는 서버의 Drizzle(DATABASE_URL, RLS 우회)로 한다.
 */
export type GenerationLogEntry = {
  purpose: LogPurpose;
  /** "공급사:모델명" */
  model: string;
  /** 모델에 보낸 내용 전체 (instructions + messages/prompt, 구조화 출력이면 스키마 이름) */
  prompt: unknown;
  /** 호출한 사용자(M1-11). 방이 지워져도 사용량을 본인 것으로 읽는다 */
  ownerId?: string | null;
  roomId?: string | null;
  messageId?: string | null;
  injectedMemoryIds?: string[];
  injectedEdgeIds?: string[];
  /** 검색 단서가 맞아 점수가 오른 기억 {기억 id: [단서…]} (M2-17) */
  injectedMemoryCues?: Record<string, string[]> | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cachedTokens: number | null;
  /** 첫 토큰까지 걸린 시간. 스트리밍이 아니면 null */
  ttftMs: number | null;
  totalMs: number;
  finishReason: string | null;
  /** 실패했을 때만. 성공이면 null */
  error: string | null;
};

/** 로그를 저장하고 새 행 id를 돌려준다. 테스트에서는 가짜 함수로 바꿔 끼운다. */
export type LogWriter = (entry: GenerationLogEntry) => Promise<string | null>;

export const dbLogWriter: LogWriter = async (entry) => {
  const [row] = await getDb()
    .insert(generationLogs)
    .values({
      purpose: entry.purpose,
      model: entry.model,
      prompt: entry.prompt ?? null,
      ownerId: entry.ownerId ?? null,
      roomId: entry.roomId ?? null,
      messageId: entry.messageId ?? null,
      injectedMemoryIds: entry.injectedMemoryIds ?? [],
      injectedEdgeIds: entry.injectedEdgeIds ?? [],
      injectedMemoryCues: entry.injectedMemoryCues ?? null,
      inputTokens: entry.inputTokens,
      outputTokens: entry.outputTokens,
      cachedTokens: entry.cachedTokens,
      ttftMs: entry.ttftMs,
      totalMs: entry.totalMs,
      finishReason: entry.finishReason,
      error: entry.error,
    })
    .returning({ id: generationLogs.id });
  return row?.id ?? null;
};

/**
 * 로그 저장이 실패해도 LLM 호출 결과(사용자 응답)는 망가뜨리지 않는다.
 * 저장 오류는 서버 로그에만 남기고 null을 돌려준다.
 */
export async function safeWriteLog(
  writer: LogWriter,
  entry: GenerationLogEntry,
): Promise<string | null> {
  try {
    return await writer(entry);
  } catch (error) {
    console.error("[llm] generation_logs 저장 실패", error);
    return null;
  }
}
