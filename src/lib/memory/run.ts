import "server-only";

import { getDb } from "@/lib/db/client";
import { isFakeLlmEnabled } from "@/lib/llm/fake-flag";

import { runMemoryJobs } from "./pipeline";
import { runSummaryJobs } from "./summary";

/**
 * 답 저장 뒤 기억 추출(M2-2·3)과 줄거리 요약(M2-4). 생성 API가 `after()`에서 부른다 — 응답을 늦추지 않는다.
 * 방 주인 확인은 부르는 쪽(생성 API)이 이미 했다. E2E(가짜 모델·가짜 Supabase, DB 없음)에서는 돌지 않는다.
 * 실패해도 던지지 않는다(작업 상태와 서버 로그에만 남는다). 추출이 실패해도 요약은 한다.
 */
export async function extractMemoriesAfterTurn(roomId: string): Promise<void> {
  if (isFakeLlmEnabled() || !process.env.DATABASE_URL) return;
  const db = getDb();
  try {
    await runMemoryJobs({ db }, roomId);
  } catch (error) {
    console.error("[memory] 추출 실행 실패", error);
  }
  try {
    await runSummaryJobs({ db }, roomId);
  } catch (error) {
    console.error("[memory] 요약 실행 실패", error);
  }
}
