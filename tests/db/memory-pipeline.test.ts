// @vitest-environment node
/**
 * 기억 파이프라인 통합 테스트 (M2 묶음 A): 실제 Postgres(마이그레이션 적용 결과) + 가짜 모델.
 * 작업 등록(6메시지) → 잡기 → LLM(가짜) → 계획·적용 → memory_ops·extracted_upto_seq, 재시도·실패, 잠금 제안,
 * 되감기 무효화까지 서버 코드 그대로 돌린다. TEST_DATABASE_URL이 있을 때만 돈다(scripts/db-test-local.sh 이후).
 */
import { randomUUID } from "node:crypto";

import { MockLanguageModelV4 } from "ai/test";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import type { ExtractResult } from "@/lib/memory/extract-schema";
import type { LogWriter } from "@/lib/llm/log";

vi.mock("server-only", () => ({}));

const url = process.env.TEST_DATABASE_URL;

const usage = {
  inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
  outputTokens: { total: 50, text: 50, reasoning: undefined },
};

/** 차례대로 답하는 가짜 모델. 문자열이면 그 글을, Error면 던진다 */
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

const empty: ExtractResult = {
  newNodes: [],
  nodeUpdates: [],
  relations: [],
  memories: [],
  invalidations: [],
};

describe.skipIf(!url)("기억 파이프라인 (DB)", () => {
  const sql = postgres(url ?? "", { max: 2, prepare: false });
  const db = drizzle(sql, { casing: "snake_case" });
  const logs: unknown[] = [];
  const logWriter: LogWriter = async (entry) => {
    logs.push(entry);
    return null;
  };
  let runMemoryJobs: typeof import("@/lib/memory/pipeline").runMemoryJobs;

  const owner = randomUUID();
  const charId = randomUUID();
  const storyId = randomUUID();
  let roomId = "";

  /** 사용자 JWT로 DB 함수 부르기(security invoker 함수의 auth.uid()) */
  async function asOwner<T>(fn: (tx: postgres.TransactionSql) => Promise<T>): Promise<T> {
    return (await sql.begin(async (tx) => {
      await tx`select set_config('request.jwt.claims', ${JSON.stringify({ sub: owner, role: "authenticated" })}, true)`;
      return fn(tx);
    })) as T;
  }

  async function addTurns(from: number, to: number) {
    for (let seq = from; seq <= to; seq++) {
      const isUser = seq % 2 === 0; // 짝수가 사용자 → 추출 범위가 사용자 메시지에서 끝난다
      await sql`insert into messages (room_id, seq, role, character_id, content)
        values (${roomId}, ${seq}, ${isUser ? "user" : "character"}, ${isUser ? null : charId},
                ${`메시지 ${seq}: ${isUser ? "하준이 말한다" : "리아가 답한다. 도윤이라는 사람이 찾아왔다."}`})`;
    }
    await sql`update rooms set next_seq = ${to + 1} where id = ${roomId}`;
  }

  const ref = async (name: string) => {
    const [n] = await sql<
      { id: string }[]
    >`select id from mem_nodes where room_id = ${roomId} and name = ${name} and status = 'active'`;
    return n?.id;
  };

  beforeAll(async () => {
    ({ runMemoryJobs } = await import("@/lib/memory/pipeline"));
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

  it("6메시지가 안 쌓이면 등록하지 않는다", async () => {
    await addTurns(3, 5); // 인트로 2 + 3 = 5개(확정은 마지막 사용자 메시지 4까지)
    const { model, calls } = scriptedModel([JSON.stringify(empty)]);
    const out = await runMemoryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId);
    expect(out).toEqual([]);
    expect(calls()).toBe(0);
  });

  it("6메시지가 쌓이면 추출해 노드·관계·기억을 넣고 모든 변경을 memory_ops에 남긴다", async () => {
    // 6(사용자)까지 확정, 7은 아직 다시 생성될 수 있는 마지막 답 → 1~6만 뽑는다
    await addTurns(6, 7);
    const result: ExtractResult = {
      newNodes: [
        {
          tempId: "new1",
          kind: "npc",
          name: "도윤",
          aliases: [],
          summary: "리아를 찾아온 남자",
          sourceSeqs: [4],
        },
        // 이미 있는 노드(리아)와 같은 이름 → 새로 만들지 않고 그 노드로
        { tempId: "new2", kind: "npc", name: "리아", aliases: [], summary: "", sourceSeqs: [4] },
      ],
      nodeUpdates: [],
      relations: [
        {
          src: "N1",
          dst: "N2",
          relation: "소꿉친구",
          description: "어릴 적 약속",
          affinity: 60,
          replacesEdgeId: null,
          sourceSeqs: [2, 4],
        },
        // 사용자 → 캐릭터: 숫자 없이
        {
          src: "N2",
          dst: "N1",
          relation: "소꿉친구",
          description: "",
          affinity: 70,
          replacesEdgeId: null,
          sourceSeqs: [3],
        },
        {
          src: "new1",
          dst: "new2",
          relation: "짝사랑",
          description: "",
          affinity: 40,
          replacesEdgeId: null,
          sourceSeqs: [4],
        },
        // 없는 노드 참조 → 버림
        {
          src: "N99",
          dst: "N1",
          relation: "적",
          description: "",
          affinity: -50,
          replacesEdgeId: null,
          sourceSeqs: [4],
        },
      ],
      memories: [
        {
          content: "하준과 리아는 축제 마지막 날 시계탑에서 만나기로 했다",
          kind: "promise",
          importance: 5,
          subjects: ["N1", "N2"],
          knowers: [],
          replacesMemoryId: null,
          storyTime: "축제 이틀 전",
          sourceSeqs: [5, 99],
        },
        {
          content: "주제 없는 기억",
          kind: "fact",
          importance: 3,
          subjects: ["X1"],
          knowers: null,
          replacesMemoryId: null,
          storyTime: null,
          sourceSeqs: [5],
        },
      ],
      invalidations: [{ target: "M7", reason: "없는 기억" }],
    };
    const { model, prompts } = scriptedModel([JSON.stringify(result)]);
    const out = await runMemoryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId);
    expect(out[0]).toMatchObject({ status: "done", applied: { nodes: 1, edges: 3, memories: 1 } });
    // 프롬프트에 대상 메시지와 기존 노드가 짧은 참조로 들어간다
    expect(prompts[0]).toContain("[seq 1]");
    expect(prompts[0]).toContain("[seq 6]");
    expect(prompts[0]).not.toContain("[seq 7]");
    expect(prompts[0]).toContain("N1 리아");

    const [room] = await sql`select extracted_upto_seq::int as e from rooms where id = ${roomId}`;
    expect(room.e).toBe(6);
    const edges = await sql<
      { src: string; dst: string; affinity: number | null; relation: string }[]
    >`
      select e.affinity, e.relation, s.name as src, d.name as dst from mem_edges e
        join mem_nodes s on s.id = e.src join mem_nodes d on d.id = e.dst
       where e.room_id = ${roomId} and e.status = 'active' order by s.name, d.name`;
    expect(edges).toEqual([
      { src: "도윤", dst: "리아", affinity: 40, relation: "짝사랑" },
      { src: "리아", dst: "하준", affinity: 60, relation: "소꿉친구" },
      { src: "하준", dst: "리아", affinity: null, relation: "소꿉친구" },
    ]);
    const [memory] = await sql<{ source_seqs: number[]; knowers: string[] }[]>`
      select m.source_seqs::int[] as source_seqs,
             array(select n.name from memory_knowers k join mem_nodes n on n.id = k.node_id
                    where k.memory_id = m.id order by n.name) as knowers
        from memories m where m.room_id = ${roomId} and m.origin = 'auto'`;
    expect(memory.source_seqs).toEqual([5]); // 대상 밖 seq(99)는 버림
    expect(memory.knowers).toEqual(["리아", "하준"]); // 비운 아는 사람 = 장면의 캐릭터 + 사용자
    const ops = await sql`select op, status from memory_ops where room_id = ${roomId} order by id`;
    expect(ops.map((o) => o.op)).toEqual([
      "add_node",
      "add_edge",
      "add_edge",
      "add_edge",
      "add_memory",
    ]);
    const [job] =
      await sql`select status, attempts, error from memory_jobs where room_id = ${roomId}`;
    expect(job.status).toBe("done");
    expect(job.error).toContain("dropped");
    expect(logs.at(-1)).toMatchObject({ purpose: "extract", roomId, ownerId: owner, error: null });
  });

  it("호감도는 한 번에 ±20까지, 관계 자체가 바뀌면 예외. 옛 관계는 대체(superseded)", async () => {
    await addTurns(8, 12);
    const result: ExtractResult = {
      ...empty,
      relations: [
        {
          src: "N1",
          dst: "N2",
          relation: "소꿉친구",
          description: "어릴 적 약속",
          affinity: 100,
          replacesEdgeId: null,
          sourceSeqs: [8],
        },
        {
          src: "N3",
          dst: "N1",
          relation: "연인",
          description: "고백함",
          affinity: 95,
          replacesEdgeId: "E1",
          sourceSeqs: [10],
        },
      ],
    };
    const { model, prompts } = scriptedModel([JSON.stringify(result)]);
    const out = await runMemoryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId);
    expect(out[0]).toMatchObject({ status: "done" });
    expect(prompts[0]).toMatch(/E1 N3\(도윤\) → N1\(리아\): 짝사랑/);
    const active = await sql<{ relation: string; affinity: number }[]>`
      select relation, affinity from mem_edges where room_id = ${roomId} and status = 'active' and affinity is not null
       order by relation collate "C"`; // CI 이미지(en_US)와 로컬(C)의 한글 정렬이 달라 고정
    expect(active).toEqual([
      { relation: "소꿉친구", affinity: 80 }, // 60 → 100 요청, +20까지
      { relation: "연인", affinity: 95 }, // 관계가 바뀐 대체는 한도 없음
    ]);
    const [old] =
      await sql`select status, valid_to_seq::int as v from mem_edges where room_id = ${roomId} and relation = '짝사랑'`;
    expect(old).toEqual({ status: "superseded", v: 10 });
  });

  it("잠긴 항목은 바꾸지 않고 제안(proposed)으로 남긴다", async () => {
    await sql`update mem_edges set locked = true where room_id = ${roomId} and relation = '소꿉친구' and affinity = 80`;
    await addTurns(13, 18);
    const result: ExtractResult = {
      ...empty,
      relations: [
        {
          src: "N1",
          dst: "N2",
          relation: "소꿉친구",
          description: "다툼",
          affinity: 50,
          replacesEdgeId: null,
          sourceSeqs: [14],
        },
      ],
    };
    const { model } = scriptedModel([JSON.stringify(result)]);
    await runMemoryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId);
    const [edge] =
      await sql`select affinity, status from mem_edges where room_id = ${roomId} and locked`;
    expect(edge).toEqual({ affinity: 80, status: "active" });
    const [op] =
      await sql`select op, status, after from memory_ops where room_id = ${roomId} order by id desc limit 1`;
    expect(op.op).toBe("update_edge");
    expect(op.status).toBe("proposed");
  });

  it("스키마가 두 번 틀리면 실패(failed), 다른 오류는 3회까지 재시도", async () => {
    await addTurns(19, 24);
    const bad = scriptedModel(["{not json", '{"newNodes": 1}']);
    const out = await runMemoryJobs({ db, model: bad.model, logWriter, retryDelayMs: 0 }, roomId);
    expect(out).toEqual([]);
    expect(bad.calls()).toBe(2);
    const [failed] =
      await sql`select status, attempts from memory_jobs where room_id = ${roomId} order by created_at desc limit 1`;
    expect(failed).toEqual({ status: "failed", attempts: 1 });

    // 방금 실패한 구간은 잠시 다시 등록하지 않는다 → 시간을 되돌려 쿨다운을 지난 것으로
    await sql`update memory_jobs set created_at = now() - interval '1 hour' where room_id = ${roomId} and status = 'failed'`;
    const flaky = scriptedModel([new Error("network down"), JSON.stringify(empty)]);
    const out2 = await runMemoryJobs(
      { db, model: flaky.model, logWriter, retryDelayMs: 0 },
      roomId,
    );
    expect(out2).toEqual([{ status: "done", applied: expect.any(Object), dropped: [] }]);
    const [retried] =
      await sql`select status, attempts from memory_jobs where room_id = ${roomId} order by created_at desc limit 1`;
    expect(retried).toEqual({ status: "done", attempts: 2 });
  });

  it("같은 구간 작업은 동시에 하나만 돈다", async () => {
    await addTurns(25, 30);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    let calls = 0;
    const model = new MockLanguageModelV4({
      doGenerate: async () => {
        calls++;
        await gate;
        return {
          content: [{ type: "text", text: JSON.stringify(empty) }],
          finishReason: { unified: "stop", raw: "STOP" },
          usage,
          warnings: [],
        };
      },
    });
    const a = runMemoryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId);
    const b = runMemoryJobs({ db, model, logWriter, retryDelayMs: 0 }, roomId);
    await new Promise((r) => setTimeout(r, 300));
    release();
    const [ra, rb] = await Promise.all([a, b]);
    expect(calls).toBe(1);
    expect([...ra, ...rb]).toHaveLength(1);
  });

  it("되감으면 그 뒤 근거의 자동 기억이 무효화되고 대체됐던 관계가 되살아난다", async () => {
    // 10번에서 생긴 '연인'(짝사랑을 대체) → 9로 되감기
    await asOwner((tx) => tx`select public.rewind_room(${roomId}, 9)`);
    const rows = await sql<{ relation: string; status: string }[]>`
      select relation, status from mem_edges where room_id = ${roomId} and relation in ('연인','짝사랑') order by relation`;
    expect(rows).toEqual([
      { relation: "연인", status: "invalidated" },
      { relation: "짝사랑", status: "active" },
    ]);
    const [room] = await sql`select extracted_upto_seq::int as e from rooms where id = ${roomId}`;
    expect(room.e).toBe(9);
    // 5번 근거의 약속은 그대로
    const [promise] =
      await sql`select status from memories where room_id = ${roomId} and kind = 'promise'`;
    expect(promise.status).toBe("active");
    expect(await ref("도윤")).toBeTruthy();
  });
});
