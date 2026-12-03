// @vitest-environment node
/**
 * 줄거리 요약 통합 테스트 (M2 묶음 B, M2-4): 실제 Postgres + 가짜 모델.
 * 20메시지마다 등록 → 요약 저장·스냅샷 → 사용자가 고쳐 잠그면 제안으로만 → 되감기 복원 → 실패 재시도.
 * TEST_DATABASE_URL이 있을 때만 돈다(scripts/db-test-local.sh 이후).
 */
import { randomUUID } from "node:crypto";

import { MockLanguageModelV4 } from "ai/test";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { LogWriter } from "@/lib/llm/log";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 50, text: 50, reasoning: undefined },
};

function scriptedModel(replies: (string | Error)[]) {
  let i = 0;
  const prompts: string[] = [];
  const model = new MockLanguageModelV4({
    doGenerate: async (options) => {
      prompts.push(JSON.stringify(options.prompt));
      const next = replies[Math.min(i++, replies.length - 1)];
      if (next instanceof Error) throw next;
      return {
        content: [{ type: "text", text: next }],
        finishReason: { unified: "stop", raw: "STOP" },
        usage,
        warnings: [],
      };
    },
  });
  return { model, prompts, calls: () => i };
}

describe.skipIf(!url)("줄거리 요약 (DB)", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });
  const db = drizzle(sql, { casing: "snake_case" });
  const logs: { purpose: string }[] = [];
  const logWriter: LogWriter = async (entry) => {
    logs.push(entry as { purpose: string });
    return null;
  };
  let runSummaryJobs: typeof import("@/lib/memory/summary").runSummaryJobs;

  const owner = randomUUID();
  const charId = randomUUID();
  const storyId = randomUUID();
  let roomId = "";

  async function asOwner<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
    return (await sql.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: owner, role: "authenticated" })}, true)`;
      return fn(tx);
    })) as T;
  }

  async function addTurns(from: number, to: number) {
    for (let seq = from; seq <= to; seq++) {
      const isUser = seq % 2 === 0;
      await sql`insert into messages (room_id, seq, role, character_id, content)
        values (${roomId}, ${seq}, ${isUser ? "user" : "character"}, ${isUser ? null : charId},
                ${`메시지 ${seq}`})`;
    }
    await sql`update rooms set next_seq = ${to + 1} where id = ${roomId}`;
  }

  const room = async () =>
    (
      await sql<
        { summary: string; locked: boolean; proposal: string | null; upto: number }[]
      >`select summary, summary_locked as locked, summary_proposal as proposal,
               summary_upto_seq::int as upto from rooms where id = ${roomId}`
    )[0];

  beforeAll(async () => {
    ({ runSummaryJobs } = await import("@/lib/memory/summary"));
    await sql`insert into auth.users (id, email) values (${owner}, ${`${owner}@example.com`})`;
    await sql`insert into profiles (id, nickname) values (${owner}, '하준')`;
    await sql`insert into characters (id, owner_id, name, example_dialogues) values (${charId}, ${owner}, '리아', '{{char}}: 안녕')`;
    await sql`insert into stories (id, owner_id, title, intro) values (${storyId}, ${owner}, '시계탑', ${"{{narrator}}: 축제 전날.\n{{char}}: 왔구나."})`;
    await sql`insert into story_characters (story_id, character_id) values (${storyId}, ${charId})`;
    roomId = await asOwner(async (tx) => {
      const [r] = await tx<{ id: string }[]>`select public.start_room(${storyId}) as id`;
      return r.id;
    });
  });

  afterAll(async () => {
    await sql`delete from profiles where id = ${owner}`;
    await sql`delete from auth.users where id = ${owner}`;
    await sql.end();
  });

  it("확정된 메시지가 20개 안 되면 요약하지 않는다", async () => {
    await addTurns(3, 19); // 인트로 2 + 17 = 19개, 확정은 18까지
    const { model, calls } = scriptedModel(["요약"]);
    expect(await runSummaryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId)).toEqual([]);
    expect(calls()).toBe(0);
  });

  it("20개가 쌓이면 요약해 저장하고 스냅샷을 남긴다(마지막 답은 빼고)", async () => {
    await addTurns(20, 21); // 확정은 20(사용자)까지, 21은 아직 바뀔 수 있는 답
    const { model, prompts } = scriptedModel(["새 줄거리: 리아와 하준은 축제 전날 만났다."]);
    const out = await runSummaryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId);
    expect(out).toEqual([
      { status: "done", text: "리아와 하준은 축제 전날 만났다.", proposed: false },
    ]);
    expect(await room()).toMatchObject({ summary: "리아와 하준은 축제 전날 만났다.", upto: 20 });
    expect(prompts[0]).toContain("[20] 하준: 메시지 20");
    expect(prompts[0]).not.toContain("메시지 21");
    expect(logs.at(-1)?.purpose).toBe("summarize");
    const snaps =
      await sql`select upto_seq::int as upto from room_summaries where room_id = ${roomId}`;
    expect(snaps.map((s) => s.upto)).toEqual([20]);
  });

  it("고쳐서 잠그면 다음 요약은 제안으로만, 이전 요약은 고친 글", async () => {
    await asOwner((tx) => tx`select public.set_room_summary(${roomId}, '내가 고친 줄거리')`);
    await addTurns(22, 41); // 21~40 확정 = 20개
    const { model, prompts } = scriptedModel(["리아와 하준은 시계탑에 올랐다."]);
    const out = await runSummaryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId);
    expect(out[0]).toMatchObject({ status: "done", proposed: true });
    expect(prompts[0]).toContain("내가 고친 줄거리");
    expect(await room()).toMatchObject({
      summary: "내가 고친 줄거리",
      locked: true,
      proposal: "리아와 하준은 시계탑에 올랐다.",
      upto: 40,
    });
  });

  it("되감으면 그 앞 스냅샷으로(잠겼으면 제안만)", async () => {
    await asOwner((tx) => tx`select public.rewind_room(${roomId}, 30)`);
    expect(await room()).toMatchObject({
      summary: "내가 고친 줄거리",
      proposal: "리아와 하준은 축제 전날 만났다.",
      upto: 20,
    });
  });

  it("실패하면 다시 시도하고, 3회 실패하면 failed", async () => {
    await asOwner((tx) => tx`select public.unlock_room_summary(${roomId})`);
    await addTurns(42, 63); // 21~30 + 42~62 확정 ≥ 20 (31~41은 되감기로 지워졌지만 seq는 다시 쓰지 않는다)
    const bad = scriptedModel([new Error("boom")]);
    const out = await runSummaryJobs({ db, model: bad.model, logWriter, retryDelayMs: 0 }, roomId);
    expect(out).toEqual([]);
    expect(bad.calls()).toBe(2); // 한 번의 실행에서 최대 2회
    const good = scriptedModel(["", "되살린 줄거리."]);
    const out2 = await runSummaryJobs(
      { db, model: good.model, logWriter, retryDelayMs: 0 },
      roomId,
    );
    // 세 번째 시도는 빈 요약 → failed, 3회 소진. 쿨다운 동안 다시 등록하지 않는다
    expect(out2).toEqual([]);
    const [job] = await sql`select status, attempts from memory_jobs
      where room_id = ${roomId} and kind = 'summarize' order by created_at desc limit 1`;
    expect(job).toMatchObject({ status: "failed", attempts: 3 });
  });
});
