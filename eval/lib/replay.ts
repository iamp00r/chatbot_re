import { randomUUID } from "node:crypto";

import type { LanguageModel } from "ai";
import type { PostgresJsDatabase } from "drizzle-orm/postgres-js";
import type postgres from "postgres";

import type { PromptInput, PromptMessage } from "@/lib/chat/prompt-builder";
import { toReplyState } from "@/lib/chat/reply-state";
import { HISTORY_FETCH_LIMIT } from "@/lib/chat/turn";
import { runMemoryJobs, type ExtractOutcome } from "@/lib/memory/pipeline";
import { generateReflection, reflectionDue, type Reflection } from "@/lib/memory/reflect";
import { parseMemorySource, type MemorySource } from "@/lib/memory/retrieve";
import { runSummaryJobs, type SummaryOutcome } from "@/lib/memory/summary";

import { scriptLines, type Scenario } from "./scenario";

/**
 * 대본 재생 (평가용 로컬 DB 전용). 실제 채팅과 같은 DB 함수·기억 파이프라인을 쓴다:
 * start_room으로 방 만들기 → 메시지를 하나씩 넣고 캐릭터 답마다 추출·요약 실행(생성 API의 `after()`와 같은 시점)
 * → room_memory_for_prompt로 화자의 기억 재료 읽기.
 * 운영 Supabase에서는 돌리지 않는다(`eval/run.ts`가 주소를 막는다).
 */

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export type EvalDb = PostgresJsDatabase<any>;

export type EvalRoom = {
  ownerId: string;
  roomId: string;
  characterId: string;
  base: Omit<PromptInput, "history" | "memory">;
};

export type ReplayDeps = {
  sql: postgres.Sql;
  db: EvalDb;
  /** 성찰(M2-20)도 돌린다: 추출이 끝날 때마다 기준을 넘었는지 보고 "지금의 캐릭터"를 새로 쓴다 */
  reflect?: {
    character: { name: string; personality: string; speechStyle: string };
    userName: string;
  };
  /** 테스트용 가짜 모델(추출·요약 공용). 없으면 환경 변수의 실제 모델 */
  model?: LanguageModel;
  logWriter?: import("@/lib/llm/log").LogWriter;
};

export type ReplayStats = {
  messages: number;
  /** 턴 번호(0부터) → 그 턴 첫 메시지의 seq. 문항 근거가 최근 대화 안인지 판단한다 */
  turnSeqs: number[];
  extract: ExtractOutcome[];
  summary: SummaryOutcome[];
  /** 실패한 작업(재시도 끝에 failed) */
  failedJobs: number;
  /** 마지막 성찰과 성찰 횟수(reflect를 켰을 때) */
  reflection: Reflection | null;
  reflections: number;
};

async function asOwner<T>(
  sql: postgres.Sql,
  owner: string,
  fn: (tx: postgres.TransactionSql) => Promise<T>,
): Promise<T> {
  return (await sql.begin(async (tx) => {
    await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: owner, role: "authenticated" })}, true)`;
    return fn(tx);
  })) as T;
}

/** 시나리오의 사용자·캐릭터·페르소나·작품을 만들고 방을 연다(인트로 포함) */
export async function createRoom(sql: postgres.Sql, s: Scenario): Promise<EvalRoom> {
  const owner = randomUUID();
  const characterId = randomUUID();
  const storyId = randomUUID();
  const personaId = randomUUID();
  const c = s.character;
  await sql`insert into auth.users (id, email) values (${owner}, ${`eval-${s.id}@example.com`})`;
  await sql`insert into profiles (id, nickname) values (${owner}, ${s.persona.name})`;
  await sql`insert into personas (id, owner_id, name, description, is_default)
    values (${personaId}, ${owner}, ${s.persona.name}, ${s.persona.description}, true)`;
  await sql`insert into characters (id, owner_id, name, tagline, personality, speech_style, background, example_dialogues)
    values (${characterId}, ${owner}, ${c.name}, ${c.tagline}, ${c.personality}, ${c.speech_style},
            ${c.background}, ${c.example_dialogues})`;
  await sql`insert into stories (id, owner_id, title, world_setting, scenario, intro)
    values (${storyId}, ${owner}, ${s.story.title}, ${s.story.world}, ${s.story.scenario}, ${s.story.intro})`;
  await sql`insert into story_characters (story_id, character_id, relationship)
    values (${storyId}, ${characterId}, ${c.relationship})`;
  const roomId = await asOwner(sql, owner, async (tx) => {
    const [r] = await tx<
      { id: string }[]
    >`select public.start_room(${storyId}, ${personaId}) as id`;
    return r.id;
  });
  return {
    ownerId: owner,
    roomId,
    characterId,
    base: {
      story: { title: s.story.title, worldSetting: s.story.world, scenario: s.story.scenario },
      speaker: {
        id: characterId,
        name: c.name,
        tagline: c.tagline,
        personality: c.personality,
        speechStyle: c.speech_style,
        background: c.background,
        exampleDialogues: c.example_dialogues,
        relationship: c.relationship,
      },
      others: [],
      user: { name: s.persona.name, description: s.persona.description },
    },
  };
}

/** 메시지 한 줄을 방 끝에 붙인다(begin_turn·save_reply 대신 직접 — 대본이라 생성이 없다) */
async function appendMessage(
  sql: postgres.Sql,
  room: EvalRoom,
  role: "user" | "character",
  content: string,
): Promise<number> {
  const [r] = await sql<{ seq: number }[]>`
    update rooms set next_seq = next_seq + 1 where id = ${room.roomId} returning (next_seq - 1)::int as seq`;
  await sql`insert into messages (room_id, seq, role, character_id, content, present_character_ids)
    values (${room.roomId}, ${r.seq}, ${role}, ${role === "character" ? room.characterId : null},
            ${content}, ${role === "character" ? [room.characterId] : []})`;
  return r.seq;
}

/**
 * 대본 전체를 재생한다. 캐릭터 답을 넣을 때마다 추출·요약을 돌린다(실제 채팅과 같은 시점·같은 규칙:
 * 6메시지마다 추출, 20메시지마다 요약, 마지막 답은 아직 바뀔 수 있어 요약에서 뺀다).
 */
export async function replayScript(
  deps: ReplayDeps,
  room: EvalRoom,
  s: Scenario,
  onProgress?: (done: number, total: number) => void,
): Promise<ReplayStats> {
  const total = scriptLines(s).length;
  const stats: ReplayStats = {
    messages: 0,
    turnSeqs: [],
    extract: [],
    summary: [],
    failedJobs: 0,
    reflection: null,
    reflections: 0,
  };
  const jobDeps = { db: deps.db, model: deps.model, logWriter: deps.logWriter, retryDelayMs: 0 };
  for (const turn of s.turns) {
    let first: number | null = null;
    for (const [role, content] of [
      ["user", turn.u],
      ["character", turn.c],
    ] as const) {
      if (!content) continue;
      const seq = await appendMessage(deps.sql, room, role, content);
      first ??= seq;
      stats.messages++;
      if (role === "character") {
        const done = await runMemoryJobs(jobDeps, room.roomId);
        stats.extract.push(...done);
        if (deps.reflect && done.some((o) => o.status === "done")) {
          const source = await loadSource(deps.sql, room);
          if (reflectionDue(source, stats.reflection?.uptoSeq ?? 0)) {
            const next = await generateReflection(
              {
                ownerId: room.ownerId,
                roomId: room.roomId,
                model: deps.model,
                logWriter: deps.logWriter,
              },
              source,
              deps.reflect.character,
              deps.reflect.userName,
              stats.reflection,
            );
            if (next) {
              stats.reflection = next;
              stats.reflections++;
            }
          }
        }
        stats.summary.push(...(await runSummaryJobs(jobDeps, room.roomId)));
      }
      onProgress?.(stats.messages, total);
    }
    stats.turnSeqs.push(first ?? 0);
  }
  const [f] = await deps.sql<{ n: number }[]>`
    select count(*)::int as n from memory_jobs where room_id = ${room.roomId} and status = 'failed'`;
  stats.failedJobs = f.n;
  return stats;
}

/** 생성 API와 같은 재료: 활성 경로의 최근 메시지(최대 HISTORY_FETCH_LIMIT개) */
export async function loadHistory(sql: postgres.Sql, room: EvalRoom): Promise<PromptMessage[]> {
  const rows = await sql<
    {
      seq: number;
      role: PromptMessage["role"];
      character_id: string | null;
      content: string;
      reply_state: unknown;
    }[]
  >`select seq::int as seq, role, character_id, content, reply_state from messages
     where room_id = ${room.roomId} and is_selected and deleted_at is null
     order by seq desc limit ${HISTORY_FETCH_LIMIT}`;
  return rows.reverse().map((m) => ({
    seq: m.seq,
    role: m.role,
    characterId: m.character_id,
    content: m.content,
    state: toReplyState(m.reply_state),
  }));
}

/** 화자가 아는 기억 재료(DB 함수 room_memory_for_prompt, 방 주인으로 호출) */
export async function loadSource(sql: postgres.Sql, room: EvalRoom): Promise<MemorySource> {
  const raw = await asOwner(sql, room.ownerId, async (tx) => {
    const [r] = await tx<{ src: unknown }[]>`
      select public.room_memory_for_prompt(${room.roomId}, ${room.characterId}) as src`;
    return r.src;
  });
  return parseMemorySource(raw);
}

/** 이 방의 활성 기억(M2-13 추출 검수 표본용). 근거 메시지 글과 대상 이름을 함께 */
export type ExtractedMemory = {
  id: string;
  kind: string;
  content: string;
  importance: number;
  subjects: string[];
  cues: string[];
  sourceSeqs: number[];
  sources: { seq: number; speaker: string; content: string }[];
};

export async function loadExtracted(
  sql: postgres.Sql,
  room: EvalRoom,
  userName: string,
  charName: string,
): Promise<ExtractedMemory[]> {
  const mems = await sql<
    {
      id: string;
      kind: string;
      content: string;
      importance: number;
      cues: string[];
      source_seqs: string[];
      subjects: string[] | null;
    }[]
  >`select m.id, m.kind, m.content, m.importance, m.cues, m.source_seqs,
           (select array_agg(n.name order by n.name) from memory_subjects s
              join mem_nodes n on n.id = s.node_id where s.memory_id = m.id) as subjects
      from memories m
     where m.room_id = ${room.roomId} and m.status = 'active' and m.origin = 'auto'
     order by m.created_at, m.id`;
  const msgs = await sql<{ seq: number; role: string; content: string }[]>`
    select seq::int as seq, role, content from messages
     where room_id = ${room.roomId} and is_selected and deleted_at is null`;
  const bySeq = new Map(msgs.map((m) => [m.seq, m]));
  return mems.map((m) => {
    const seqs = m.source_seqs.map(Number);
    return {
      id: m.id,
      kind: m.kind,
      content: m.content,
      importance: m.importance,
      subjects: m.subjects ?? [],
      cues: m.cues,
      sourceSeqs: seqs,
      sources: seqs.flatMap((seq) => {
        const msg = bySeq.get(seq);
        if (!msg) return [];
        const speaker =
          msg.role === "user" ? userName : msg.role === "character" ? charName : "서술";
        return [{ seq, speaker, content: msg.content }];
      }),
    };
  });
}
