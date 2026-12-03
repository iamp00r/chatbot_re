import { NoObjectGeneratedError, type LanguageModel } from "ai";
import { sql } from "drizzle-orm";

import { generateStructured, type ReasoningLevel } from "@/lib/llm/gateway";
import type { LogWriter } from "@/lib/llm/log";

import { EXTRACT_SCHEMA_NAME, extractResultSchema, type ExtractResult } from "./extract-schema";
import { planExtraction, type Dropped } from "./plan";
import { buildExtractPrompt, EXTRACT_PROMPT_VERSION } from "./prompts/extract";
import {
  applyPlan,
  loadMemoryState,
  loadMessages,
  loadRoomBasics,
  pendingSeqs,
  planStateFrom,
  selectPromptContext,
  type ApplySummary,
  type Db,
  type Exec,
} from "./store";

/**
 * 기억 추출 작업 큐와 실행기 (명세서 §5.1 8단계, §6.2 — M2-2·M2-3).
 *
 * 흐름: 답 저장 → `after()`에서 `runMemoryJobs` → 추출 위치 뒤 활성 메시지가 6개 이상이면 작업 등록
 * → 작업 하나를 잡아(running) LLM 1회(스키마 불일치면 1회 더) → 트랜잭션에서 방 상태를 다시 읽어 계획·적용
 * → `extracted_upto_seq` 갱신, 작업 done.
 *
 * 중복 방지: DB가 방마다 진행 중인(queued·running) extract 작업을 하나만 허용한다(`memory_jobs_one_active`).
 * 잡을 때는 `for update skip locked`. 되감기·다시 생성은 진행 중인 작업을 canceled로 바꾸므로, 그 사이에 끝난
 * LLM 결과는 적용 단계에서 버린다(작업이 running이 아니면 적용하지 않음).
 * 재시도: 실패하면 queued로 되돌려 3회까지(같은 실행 안에서 바로, 또는 다음 답 저장 때). 3회째 실패면 failed.
 */

/** 추출 위치 뒤 활성 메시지가 이만큼 쌓이면 추출한다(사용자·캐릭터 3번씩). 환경 변수 EXTRACT_EVERY로 바꿀 수 있다 */
export const EXTRACT_EVERY = 6;

export function extractEvery(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.EXTRACT_EVERY);
  return Number.isInteger(n) && n >= 2 && n <= EXTRACT_MAX_MESSAGES ? n : EXTRACT_EVERY;
}
/** 한 번에 추출할 최대 메시지 수(명세 §6.2 입력 1) */
export const EXTRACT_MAX_MESSAGES = 12;
export const MAX_ATTEMPTS = 3;
/** 작업 하나를 잡아 두는 시간. 넘기면(함수가 죽었다면) 다음 실행이 다시 잡는다 */
const LOCK_MINUTES = 3;
/** 한 번의 실행(답 하나 저장 뒤)에서 돌릴 최대 횟수(재시도 포함). 밀린 구간은 다음 답 뒤에 이어서 */
const MAX_RUNS_PER_CALL = 3;
/** 3회 모두 실패한 구간을 다시 등록하기 전에 기다리는 시간 */
const FAILED_COOLDOWN_MINUTES = 10;
/** 추출 호출의 추론 정도. 낮게(비용·시간) — 추출은 규칙을 따르는 일이라 깊은 추론이 필요 없다 */
export const EXTRACT_REASONING: ReasoningLevel = "low";
export const EXTRACT_MAX_OUTPUT_TOKENS = 4096;

export type MemoryJob = {
  id: string;
  roomId: string;
  fromSeq: number;
  toSeq: number;
  attempts: number;
};

export type PipelineDeps = {
  db: Db;
  /** 테스트용: 가짜 모델·로그 저장 */
  model?: LanguageModel;
  logWriter?: LogWriter;
  /** 재시도 사이 대기(ms). 테스트는 0 */
  retryDelayMs?: number;
};

type Row = Record<string, unknown>;
async function rows<T extends Row>(db: Exec, query: ReturnType<typeof sql>): Promise<T[]> {
  return (await db.execute(query)) as unknown as T[];
}

/** 스키마 검증이 두 번 모두 실패한 경우 — 다시 해도 같으니 바로 failed */
export class ExtractSchemaError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ExtractSchemaError";
  }
}

// ─────────────────────────── 큐 ───────────────────────────

/**
 * 추출할 때가 됐으면 작업을 등록한다. 방에 기본 노드가 없으면(이 기능 전에 만든 방) 먼저 만든다.
 * 돌려주는 값: 새로 등록했는지.
 */
export async function enqueueExtractIfDue(db: Db, roomId: string): Promise<boolean> {
  await db.execute(sql`select private.ensure_room_nodes(${roomId})`);
  const room = await loadRoomBasics(db, roomId);
  if (!room) return false;
  const seqs = await pendingSeqs(db, roomId, room.extractedUptoSeq);
  if (seqs.length < extractEvery()) return false;
  const fromSeq = room.extractedUptoSeq + 1;
  const toSeq = seqs[Math.min(seqs.length, EXTRACT_MAX_MESSAGES) - 1];

  const [recentFail] = await rows<{ id: string }>(
    db,
    sql`select id from memory_jobs
         where room_id = ${roomId} and kind = 'extract' and status = 'failed' and from_seq = ${fromSeq}
           and created_at > now() - make_interval(mins => ${FAILED_COOLDOWN_MINUTES})
         limit 1`,
  );
  if (recentFail) return false;

  const inserted = await rows<{ id: string }>(
    db,
    sql`insert into memory_jobs (room_id, kind, from_seq, to_seq)
        values (${roomId}, 'extract', ${fromSeq}, ${toSeq})
        on conflict do nothing
        returning id`,
  );
  return inserted.length > 0;
}

/** 방의 추출 작업 하나를 잡는다(queued 또는 잠금이 풀린 running). 없으면 null */
export async function claimExtractJob(db: Db, roomId: string): Promise<MemoryJob | null> {
  // 3회를 다 쓰고 멈춘 작업은 failed로 정리
  await db.execute(sql`update memory_jobs set status = 'failed', error = coalesce(error, 'timeout')
       where room_id = ${roomId} and kind = 'extract' and status = 'running'
         and locked_until < now() and attempts >= ${MAX_ATTEMPTS}`);
  const [job] = await rows<{
    id: string;
    room_id: string;
    from_seq: number;
    to_seq: number;
    attempts: number;
  }>(
    db,
    sql`update memory_jobs
           set status = 'running', attempts = attempts + 1,
               locked_until = now() + make_interval(mins => ${LOCK_MINUTES})
         where id = (
           select id from memory_jobs
            where room_id = ${roomId} and kind = 'extract' and attempts < ${MAX_ATTEMPTS}
              and (status = 'queued' or (status = 'running' and locked_until < now()))
            order by created_at
            limit 1
            for update skip locked)
        returning id, room_id, from_seq::int as from_seq, to_seq::int as to_seq, attempts`,
  );
  if (!job) return null;
  return {
    id: job.id,
    roomId: job.room_id,
    fromSeq: job.from_seq,
    toSeq: job.to_seq,
    attempts: job.attempts,
  };
}

async function failJob(db: Db, job: MemoryJob, error: unknown, permanent: boolean) {
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  await db.execute(sql`update memory_jobs
       set status = case when ${permanent} or attempts >= ${MAX_ATTEMPTS} then 'failed' else 'queued' end,
           error = ${text.slice(0, 1000)}, locked_until = null
     where id = ${job.id} and status = 'running'`);
}

// ─────────────────────────── 추출 한 번 ───────────────────────────

export type ExtractOutcome =
  | { status: "done"; applied: ApplySummary; dropped: Dropped[] }
  | { status: "canceled" }
  | { status: "empty" };

/**
 * 작업 하나 실행: 대상 메시지·기존 기억 읽기 → LLM(스키마 불일치면 1회 더) → 트랜잭션에서 다시 읽어 계획·적용.
 */
export async function runExtractJob(deps: PipelineDeps, job: MemoryJob): Promise<ExtractOutcome> {
  const { db } = deps;
  const room = await loadRoomBasics(db, job.roomId);
  if (!room) return { status: "canceled" };
  const messages = await loadMessages(db, job.roomId, job.fromSeq, job.toSeq, room.userName);
  if (!messages.length) {
    await finishJob(db, job, null);
    return { status: "empty" };
  }
  const state = await loadMemoryState(db, job.roomId);
  const { input, refs } = selectPromptContext(state, messages, room.userName);
  const prompt = buildExtractPrompt(input);

  const call = () =>
    generateStructured<ExtractResult>(
      {
        purpose: "extract",
        ownerId: room.ownerId,
        roomId: job.roomId,
        model: deps.model,
        logWriter: deps.logWriter,
      },
      {
        instructions: prompt.instructions,
        prompt: prompt.prompt,
        schema: extractResultSchema,
        schemaName: `${EXTRACT_SCHEMA_NAME}:${EXTRACT_PROMPT_VERSION}`,
        reasoning: EXTRACT_REASONING,
        maxOutputTokens: EXTRACT_MAX_OUTPUT_TOKENS,
      },
    );
  let result: ExtractResult;
  try {
    result = (await call()).object;
  } catch (error) {
    if (!NoObjectGeneratedError.isInstance(error)) throw error;
    // 스키마 검증 실패는 1회만 다시(명세 §6.2 적용 1단계)
    try {
      result = (await call()).object;
    } catch (again) {
      if (NoObjectGeneratedError.isInstance(again)) {
        throw new ExtractSchemaError(`스키마 검증 2회 실패: ${again.message}`);
      }
      throw again;
    }
  }

  const targetSeqs = messages.map((m) => m.seq);
  return db.transaction(async (tx) => {
    // 방을 잠그고(되감기·다시 생성과 순서를 맞춘다) 작업이 아직 내 것인지 확인
    const [locked] = await rows<{ extracted: number }>(
      tx,
      sql`select coalesce(extracted_upto_seq, 0)::int as extracted from rooms where id = ${job.roomId} for update`,
    );
    const [current] = await rows<{ status: string }>(
      tx,
      sql`select status from memory_jobs where id = ${job.id} for update`,
    );
    if (!locked || current?.status !== "running" || locked.extracted >= job.toSeq) {
      return { status: "canceled" } as const;
    }
    // LLM을 기다리는 동안 바뀌었을 수 있으니 지금 상태로 계획한다(참조는 프롬프트 때 것 그대로)
    const fresh = await loadMemoryState(tx as unknown as Db, job.roomId);
    const plan = planExtraction(result, planStateFrom(fresh, refs, targetSeqs));
    const applied = await applyPlan(tx, job.roomId, job.id, plan.actions);
    await finishJob(tx, job, plan.dropped);
    return { status: "done", applied, dropped: plan.dropped } as const;
  });
}

async function finishJob(db: Exec, job: MemoryJob, dropped: Dropped[] | null) {
  await db.execute(sql`update rooms set extracted_upto_seq = greatest(coalesce(extracted_upto_seq, 0), ${job.toSeq})
       where id = ${job.roomId}`);
  // 버린 연산은 error 칸에 요약해 둔다(검수·프롬프트 튜닝용, 실패가 아님)
  const note = dropped?.length
    ? `dropped ${dropped.length}: ${dropped
        .slice(0, 10)
        .map((d) => `${d.what}(${d.reason})`)
        .join("; ")}`.slice(0, 1000)
    : null;
  await db.execute(sql`update memory_jobs set status = 'done', locked_until = null, error = ${note}
       where id = ${job.id}`);
}

// ─────────────────────────── 실행기 ───────────────────────────

/**
 * 답 저장 뒤 부른다(`after()`). 추출할 때가 됐으면 등록하고, 잡을 수 있는 작업을 돌린다(재시도 포함).
 * 오류를 던지지 않는다(채팅 응답과 무관하게 서버 로그에만 남긴다).
 */
export async function runMemoryJobs(deps: PipelineDeps, roomId: string): Promise<ExtractOutcome[]> {
  const outcomes: ExtractOutcome[] = [];
  for (let i = 0; i < MAX_RUNS_PER_CALL; i++) {
    let job: MemoryJob | null = null;
    try {
      await enqueueExtractIfDue(deps.db, roomId);
      job = await claimExtractJob(deps.db, roomId);
      if (!job) break;
      outcomes.push(await runExtractJob(deps, job));
    } catch (error) {
      console.error("[memory] 추출 실패", { roomId, job: job?.id, attempt: job?.attempts }, error);
      if (!job) break;
      try {
        await failJob(deps.db, job, error, error instanceof ExtractSchemaError);
      } catch (e) {
        console.error("[memory] 작업 상태 기록 실패", e);
        break;
      }
      const delay = deps.retryDelayMs ?? 1500 * job.attempts;
      if (delay > 0) await new Promise((r) => setTimeout(r, delay));
    }
  }
  return outcomes;
}
