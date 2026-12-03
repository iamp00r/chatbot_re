import type { LanguageModel } from "ai";
import { sql } from "drizzle-orm";

import { getModelId, type ModelId } from "@/lib/llm/config";
import { generate } from "@/lib/llm/gateway";
import type { LogWriter } from "@/lib/llm/log";

import { buildSummaryPrompt, cleanSummary, type SummaryPromptMessage } from "./prompts/summarize";
import { loadMessages, type Db, type Exec } from "./store";

/**
 * 줄거리 요약 작업 (명세서 §6.6, M2-4).
 *
 * 흐름: 답 저장 → `after()`에서 추출 다음에 `runSummaryJobs` → 요약 위치 뒤 "확정된" 메시지(마지막 사용자 메시지까지,
 * 추출과 같은 기준)가 20개 이상이면 작업 등록 → 잡기 → LLM 1회(이전 요약 + 최대 30개) → 트랜잭션에서 저장.
 *
 * 저장: `rooms.summary`와 `summary_upto_seq`를 옮기고 스냅샷(`room_summaries`, 방마다 최근 10개)을 남긴다 — 되감기 때 복원용.
 * 되감기는 진행 중인 요약 작업을 canceled로 바꾸므로, 그 사이에 끝난 결과는 버린다.
 * 사용자가 고쳐 잠근 요약은 AI가 건드리지 않는다 — 잠긴 동안은 요약을 아예 부르지 않는다(제안도 없음, C1 검수 결정:
 * 토큰 절약, 이상하면 사용자가 고친다). 잠금을 풀면 그때까지 쌓인 메시지를 고친 요약에 이어 요약한다.
 */

/** 요약 위치 뒤 확정된 메시지가 이만큼 쌓이면 요약한다(M2-4 인수 조건). 환경 변수 SUMMARY_EVERY로 바꿀 수 있다 */
export const SUMMARY_EVERY = 20;
export function summaryEvery(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.SUMMARY_EVERY);
  return Number.isInteger(n) && n >= 4 && n <= SUMMARY_MAX_MESSAGES ? n : SUMMARY_EVERY;
}
/** 한 번에 요약할 최대 메시지 수(명세 §6.6) */
export const SUMMARY_MAX_MESSAGES = 30;
export const SUMMARY_MAX_ATTEMPTS = 3;
/** 방마다 남길 스냅샷 수(명세 §6.5) */
export const SUMMARY_SNAPSHOTS_KEPT = 10;
const LOCK_MINUTES = 3;
const MAX_RUNS_PER_CALL = 2;
export const SUMMARY_MAX_OUTPUT_TOKENS = 1500;

export type SummaryDeps = {
  db: Db;
  model?: LanguageModel;
  logWriter?: LogWriter;
  retryDelayMs?: number;
};

type Row = Record<string, unknown>;
async function rows<T extends Row>(db: Exec, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

/**
 * 요약 모델: `LLM_SUMMARY_MODEL`이 있으면 그것, 없으면 추출 모델(`LLM_EXTRACT_MODEL`, Flash-Lite).
 * 묶음 B 결정(2026-12-03): 요약도 비용 때문에 Flash-Lite — 환경 변수를 하나 더 늘리지 않는다.
 */
export function summaryModelId(env: Record<string, string | undefined> = process.env): ModelId {
  return env.LLM_SUMMARY_MODEL?.trim() ? getModelId("summarize", env) : getModelId("extract", env);
}

type SummaryRoom = {
  ownerId: string;
  storyTitle: string;
  userName: string;
  summary: string;
  locked: boolean;
  uptoSeq: number;
};

async function loadSummaryRoom(db: Exec, roomId: string): Promise<SummaryRoom | null> {
  const [r] = await rows<{
    owner_id: string;
    title: string;
    user_name: string;
    summary: string | null;
    locked: boolean | null;
    upto: number;
  }>(
    db,
    sql`select r.owner_id, s.title, r.summary, r.summary_locked as locked,
               coalesce(r.summary_upto_seq, 0)::int as upto,
               coalesce(nullif(btrim(p.name), ''), pr.nickname, '나') as user_name
          from rooms r
          join stories s on s.id = r.story_id
          join profiles pr on pr.id = r.owner_id
          left join personas p on p.id = r.persona_id
         where r.id = ${roomId}`,
  );
  if (!r) return null;
  return {
    ownerId: r.owner_id,
    storyTitle: r.title,
    userName: r.user_name,
    summary: r.summary ?? "",
    locked: r.locked ?? false,
    uptoSeq: r.upto,
  };
}

/** 요약 위치 뒤 확정된 활성 메시지 seq(오름차순). 인트로는 빼지 않는다(첫 장면도 줄거리다) */
async function pendingSummarySeqs(db: Exec, roomId: string, afterSeq: number): Promise<number[]> {
  const list = await rows<{ seq: number }>(
    db,
    sql`select m.seq::int as seq from messages m
         where m.room_id = ${roomId} and m.is_selected and m.deleted_at is null and m.seq > ${afterSeq}
           and m.role <> 'system'
           and m.seq <= (select max(u.seq) from messages u
                          where u.room_id = ${roomId} and u.is_selected and u.deleted_at is null
                            and u.role = 'user')
         order by m.seq`,
  );
  return list.map((m) => m.seq);
}

export async function enqueueSummaryIfDue(db: Db, roomId: string): Promise<boolean> {
  const room = await loadSummaryRoom(db, roomId);
  if (!room || room.locked) return false;
  const seqs = await pendingSummarySeqs(db, roomId, room.uptoSeq);
  if (seqs.length < summaryEvery()) return false;
  const toSeq = seqs[Math.min(seqs.length, SUMMARY_MAX_MESSAGES) - 1];
  // 3회 모두 실패한 구간은 잠시 쉰다(답마다 다시 불러 비용이 새지 않게)
  const [recentFail] = await rows<{ id: string }>(
    db,
    sql`select id from memory_jobs
         where room_id = ${roomId} and kind = 'summarize' and status = 'failed'
           and from_seq = ${room.uptoSeq + 1} and created_at > now() - interval '10 minutes'
         limit 1`,
  );
  if (recentFail) return false;
  const inserted = await rows<{ id: string }>(
    db,
    sql`insert into memory_jobs (room_id, kind, from_seq, to_seq)
        values (${roomId}, 'summarize', ${room.uptoSeq + 1}, ${toSeq})
        on conflict do nothing
        returning id`,
  );
  return inserted.length > 0;
}

export type SummaryJob = {
  id: string;
  roomId: string;
  fromSeq: number;
  toSeq: number;
  attempts: number;
};

export async function claimSummaryJob(db: Db, roomId: string): Promise<SummaryJob | null> {
  await db.execute(sql`update memory_jobs set status = 'failed', error = coalesce(error, 'timeout')
       where room_id = ${roomId} and kind = 'summarize' and status = 'running'
         and locked_until < now() and attempts >= ${SUMMARY_MAX_ATTEMPTS}`);
  const [job] = await rows<{ id: string; from_seq: number; to_seq: number; attempts: number }>(
    db,
    sql`update memory_jobs
           set status = 'running', attempts = attempts + 1,
               locked_until = now() + make_interval(mins => ${LOCK_MINUTES})
         where id = (
           select id from memory_jobs
            where room_id = ${roomId} and kind = 'summarize' and attempts < ${SUMMARY_MAX_ATTEMPTS}
              and (status = 'queued' or (status = 'running' and locked_until < now()))
            order by created_at
            limit 1
            for update skip locked)
        returning id, from_seq::int as from_seq, to_seq::int as to_seq, attempts`,
  );
  if (!job) return null;
  return { id: job.id, roomId, fromSeq: job.from_seq, toSeq: job.to_seq, attempts: job.attempts };
}

export type SummaryOutcome =
  { status: "done"; text: string } | { status: "canceled" } | { status: "empty" };

/** 작업 하나: 이전 요약 + 대상 메시지 → LLM → 트랜잭션에서 저장(그 사이 잠겼으면 버림) */
export async function runSummaryJob(deps: SummaryDeps, job: SummaryJob): Promise<SummaryOutcome> {
  const { db } = deps;
  const room = await loadSummaryRoom(db, job.roomId);
  if (!room) return { status: "canceled" };
  const messages = (
    await loadMessages(db, job.roomId, job.fromSeq, job.toSeq, room.userName)
  ).filter((m) => m.role !== "system");
  if (!messages.length) {
    await db.execute(
      sql`update memory_jobs set status = 'done', locked_until = null where id = ${job.id}`,
    );
    return { status: "empty" };
  }
  if (room.locked) {
    await db.execute(sql`update memory_jobs set status = 'canceled', locked_until = null,
           error = 'canceled: summary locked' where id = ${job.id}`);
    return { status: "canceled" };
  }
  const previous = room.summary;
  const prompt = buildSummaryPrompt({
    storyTitle: room.storyTitle,
    userName: room.userName,
    previous,
    messages: messages as SummaryPromptMessage[],
  });
  const result = await generate(
    {
      purpose: "summarize",
      ownerId: room.ownerId,
      roomId: job.roomId,
      model: deps.model,
      logWriter: deps.logWriter,
      useModel: deps.model ? undefined : summaryModelId(),
    },
    {
      instructions: prompt.instructions,
      prompt: prompt.prompt,
      reasoning: "low",
      maxOutputTokens: SUMMARY_MAX_OUTPUT_TOKENS,
    },
  );
  const text = cleanSummary(result.text);
  if (!text) throw new Error("빈 요약");

  return db.transaction(async (tx) => {
    const [locked] = await rows<{ upto: number; summary_locked: boolean | null }>(
      tx,
      sql`select coalesce(summary_upto_seq, 0)::int as upto, summary_locked from rooms
           where id = ${job.roomId} for update`,
    );
    const [current] = await rows<{ status: string }>(
      tx,
      sql`select status from memory_jobs where id = ${job.id} for update`,
    );
    if (!locked || current?.status !== "running" || locked.upto >= job.toSeq) {
      return { status: "canceled" } as const;
    }
    // LLM을 기다리는 사이 사용자가 고쳐 잠갔으면 버린다
    if (locked.summary_locked) {
      await tx.execute(sql`update memory_jobs set status = 'canceled', locked_until = null,
             error = 'canceled: summary locked' where id = ${job.id}`);
      return { status: "canceled" } as const;
    }
    await tx.execute(sql`update rooms set summary = ${text}, summary_proposal = null,
           summary_upto_seq = ${job.toSeq} where id = ${job.roomId}`);
    await tx.execute(sql`insert into room_summaries (room_id, upto_seq, text)
         values (${job.roomId}, ${job.toSeq}, ${text})`);
    await tx.execute(sql`delete from room_summaries where room_id = ${job.roomId} and id not in (
           select id from room_summaries where room_id = ${job.roomId}
            order by upto_seq desc, id desc limit ${SUMMARY_SNAPSHOTS_KEPT})`);
    await tx.execute(sql`update memory_jobs set status = 'done', locked_until = null, error = null
         where id = ${job.id}`);
    return { status: "done", text } as const;
  });
}

/** 답 저장 뒤(추출 다음에) 부른다. 오류를 던지지 않는다 */
export async function runSummaryJobs(deps: SummaryDeps, roomId: string): Promise<SummaryOutcome[]> {
  const outcomes: SummaryOutcome[] = [];
  for (let i = 0; i < MAX_RUNS_PER_CALL; i++) {
    let job: SummaryJob | null = null;
    try {
      await enqueueSummaryIfDue(deps.db, roomId);
      job = await claimSummaryJob(deps.db, roomId);
      if (!job) break;
      outcomes.push(await runSummaryJob(deps, job));
    } catch (error) {
      console.error("[memory] 요약 실패", { roomId, job: job?.id, attempt: job?.attempts }, error);
      if (!job) break;
      const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
      try {
        await deps.db.execute(sql`update memory_jobs
             set status = case when attempts >= ${SUMMARY_MAX_ATTEMPTS} then 'failed' else 'queued' end,
                 error = ${text.slice(0, 1000)}, locked_until = null
           where id = ${job.id} and status = 'running'`);
      } catch (e) {
        console.error("[memory] 요약 작업 상태 기록 실패", e);
        break;
      }
      const delay = deps.retryDelayMs ?? 1500 * job.attempts;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    }
  }
  return outcomes;
}
