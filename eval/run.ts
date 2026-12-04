/**
 * 평가 하네스 실행기 (명세 §11, M2-12). 사용법은 `eval/README.md`.
 *
 *   pnpm eval -- --label v1 [--reps 3] [--only promise-lighthouse] [--fake]
 *
 * 1) 시나리오마다 평가용 DB에 방을 만들고 대본을 재생한다(실제 추출·요약 파이프라인)
 * 2) 문항마다 조건 A/B/C 프롬프트로 캐릭터 답을 받는다(반복 --reps번)
 * 3) 답을 LLM이 채점한다(조건을 모름)
 * 4) `eval/reports/<label>.md`(리포트)와 `<label>.json`(원자료: 답·채점·추출된 기억)을 쓴다
 *
 * 모든 LLM 호출은 게이트웨이로 → 평가용 DB의 generation_logs에 남고, 비용은 거기서 계산한다.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import {
  CURRENT_PROMPT_VERSION,
  MAX_OUTPUT_TOKENS,
  CHAT_REASONING,
} from "@/lib/chat/prompt-builder";
import { splitReplyState } from "@/lib/chat/reply-state";
import { generate, generateStructured } from "@/lib/llm/gateway";
import type { ModelId } from "@/lib/llm/config";
import { EXTRACT_PROMPT_VERSION } from "@/lib/memory/prompts/extract";

import {
  buildConditionPrompt,
  CONDITIONS,
  DEFAULT_CONDITIONS,
  type Condition,
} from "./lib/conditions";
import { fakeModel } from "./lib/fake";
import {
  buildJudgePrompt,
  JUDGE_PROMPT_VERSION,
  JUDGE_SCHEMA_NAME,
  judgeSchema,
} from "./lib/judge";
import { mapLimit } from "./lib/limit";
import {
  createRoom,
  loadExtracted,
  loadHistory,
  loadSource,
  replayScript,
  type ExtractedMemory,
} from "./lib/replay";
import { renderReport, type ProbeResult, type ScenarioPipeline, type UsageRow } from "./lib/report";
import { loadScenarios } from "./lib/scenario";

const ROOT = join(import.meta.dirname, "..");

const { values: args } = parseArgs({
  // `pnpm eval -- --label x`처럼 넘긴 "--"는 버린다
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    label: { type: "string", default: "" },
    reps: { type: "string", default: "3" },
    only: { type: "string", default: "" },
    conditions: { type: "string", default: DEFAULT_CONDITIONS.join(",") },
    concurrency: { type: "string", default: "4" },
    // 최근 대화 토큰 예산. 대본의 답은 실제 답(약 800자)보다 훨씬 짧아서 운영값(3,000)이면 대본 대부분이 들어간다.
    // 운영에서 3,000토큰은 3~4턴 — 평가는 약 10턴(20메시지)이 들어가는 500으로(운영보다 넉넉 = 기억 효과를 작게 재는 쪽)
    "history-budget": { type: "string", default: "500" },
    fake: { type: "boolean", default: false },
    title: { type: "string", default: "" },
  },
});

const DEFAULTS: Record<string, string> = {
  // 운영과 같은 모델(docs/00 "다음 할 일" 0번). 바꾸려면 환경 변수로
  LLM_CHAT_MODEL: "google:gemini-3.5-flash",
  LLM_EXTRACT_MODEL: "google:gemini-3.5-flash-lite",
  EVAL_JUDGE_MODEL: "google:gemini-3.5-flash",
};
for (const [k, v] of Object.entries(DEFAULTS)) process.env[k] ||= v;

function dbUrl(): string {
  const url = process.env.EVAL_DATABASE_URL;
  if (!url) throw new Error("EVAL_DATABASE_URL이 필요합니다(scripts/eval-db.sh가 만든 로컬 DB).");
  if (/supabase\.(co|com)/.test(url)) throw new Error("운영 Supabase에는 평가를 돌리지 않습니다.");
  return url;
}

async function main() {
  const url = dbUrl();
  // 게이트웨이의 기본 로그 저장(dbLogWriter)이 평가용 DB에 쓰게 한다
  process.env.DATABASE_URL = url;
  const reps = Math.max(1, Number(args.reps) || 1);
  const concurrency = Math.max(1, Number(args.concurrency) || 1);
  const historyBudget = Math.max(200, Number(args["history-budget"]) || 500);
  const conditions = args.conditions.split(",").filter(Boolean) as Condition[];
  const unknown = conditions.filter((c) => !(CONDITIONS as readonly string[]).includes(c));
  if (unknown.length)
    throw new Error(`모르는 조건: ${unknown.join(", ")} (가능: ${CONDITIONS.join(", ")})`);
  const label = args.label || new Date().toISOString().slice(0, 16).replace(/[:T]/g, "-");
  const scenarios = loadScenarios(
    join(ROOT, "eval/scenarios"),
    args.only.split(",").filter(Boolean),
  );
  if (!scenarios.length) throw new Error("시나리오가 없습니다.");

  const sql = postgres(url, { max: 8, prepare: false, onnotice: () => {} });
  const db = drizzle(sql, { casing: "snake_case" });
  const model = args.fake ? fakeModel() : undefined;
  const judgeModel = process.env.EVAL_JUDGE_MODEL as ModelId;

  const owners: string[] = [];
  const results: ProbeResult[] = [];
  const pipelines: ScenarioPipeline[] = [];
  const extracted: Record<string, ExtractedMemory[]> = {};
  const reflections: Record<string, string[]> = {};
  const started = Date.now();

  try {
    for (const s of scenarios) {
      log(`▶ ${s.id}: 방 만들기·대본 재생(${s.turns.length}턴)`);
      const room = await createRoom(sql, s);
      owners.push(room.ownerId);
      const reflect = conditions.includes("CR")
        ? {
            character: {
              name: s.character.name,
              personality: s.character.personality,
              speechStyle: s.character.speech_style,
            },
            userName: s.persona.name,
          }
        : undefined;
      const stats = await replayScript({ sql, db, model, reflect }, room, s, (done, total) => {
        if (done % 20 === 0 || done === total) log(`  재생 ${done}/${total}`);
      });
      const history = await loadHistory(sql, room);
      const source = await loadSource(sql, room);
      extracted[s.id] = await loadExtracted(sql, room, s.persona.name, s.character.name);
      if (reflect) reflections[s.id] = stats.reflection?.lines ?? [];
      log(
        `  성찰 ${stats.reflections}회 · 기억 ${source.memories.length} · 관계 ${source.edges.length} · 인물 ${source.nodes.length} · 실패 작업 ${stats.failedJobs}`,
      );

      const jobs = s.probes.flatMap((probe) =>
        conditions.flatMap((condition) =>
          Array.from({ length: reps }, (_, rep) => ({ probe, condition, rep })),
        ),
      );
      let included = 0;
      const nextSeq = (history.at(-1)?.seq ?? 0) + 1;
      const probeResults = await mapLimit(jobs, concurrency, async ({ probe, condition, rep }) => {
        const withAsk = [
          ...history,
          { seq: nextSeq, role: "user" as const, characterId: null, content: probe.ask },
        ];
        const { prompt, retrieval } = buildConditionPrompt(
          condition,
          { ...room.base, historyBudget },
          withAsk,
          source,
          stats.reflection?.lines,
        );
        included += prompt.stats.historyIncluded;
        const oldestSeq = withAsk[withAsk.length - prompt.stats.historyIncluded]?.seq ?? 0;
        const inWindow = probe.from_turn
          ? (stats.turnSeqs[probe.from_turn - 1] ?? 0) >= oldestSeq
          : null;
        const base: ProbeResult = {
          scenarioId: s.id,
          probeId: probe.id,
          axis: probe.axis,
          condition,
          rep,
          reply: "",
          pass: false,
          reason: "",
          inWindow,
          injected: retrieval ? retrieval.memories.length + retrieval.edges.length : 0,
        };
        try {
          const { text } = await generate(
            {
              purpose: "chat",
              ownerId: room.ownerId,
              roomId: room.roomId,
              injectedMemoryIds: retrieval?.memories.map((m) => m.id),
              injectedEdgeIds: retrieval?.edges.map((e) => e.id),
              model,
            },
            {
              instructions: prompt.instructions,
              messages: prompt.messages,
              maxOutputTokens: MAX_OUTPUT_TOKENS,
              reasoning: CHAT_REASONING,
            },
          );
          const reply = splitReplyState(text).body || text;
          const j = buildJudgePrompt(s, probe, reply);
          const { object } = await generateStructured(
            {
              purpose: "chat",
              logPurpose: "eval",
              useModel: judgeModel,
              ownerId: room.ownerId,
              roomId: room.roomId,
              model,
            },
            {
              instructions: j.instructions,
              prompt: j.prompt,
              schema: judgeSchema,
              schemaName: `${JUDGE_SCHEMA_NAME}:${JUDGE_PROMPT_VERSION}`,
              temperature: 0,
              reasoning: "low",
              maxOutputTokens: 1024,
            },
          );
          return { ...base, reply, pass: object.pass, reason: object.reason };
        } catch (error) {
          return {
            ...base,
            error: error instanceof Error ? error.message.slice(0, 200) : String(error),
          };
        }
      });
      results.push(...probeResults);
      const errors = probeResults.filter((r) => r.error).length;
      log(`  문항 ${jobs.length}건 완료${errors ? ` (오류 ${errors})` : ""}`);
      pipelines.push({
        scenarioId: s.id,
        messages: stats.messages,
        memories: source.memories.length,
        edges: source.edges.length,
        nodes: source.nodes.length,
        extractJobs: stats.extract.length,
        failedJobs: stats.failedJobs,
        historyIncluded: jobs.length ? included / jobs.length : 0,
      });
    }

    const usage = await sql<UsageRow[]>`
      select purpose, model, count(*)::int as calls,
             coalesce(sum(input_tokens), 0)::int as "inputTokens",
             coalesce(sum(output_tokens), 0)::int as "outputTokens",
             coalesce(sum(cached_tokens), 0)::int as "cachedTokens",
             count(*) filter (where error is not null)::int as errors
        from generation_logs where owner_id = any(${owners}::uuid[])
       group by purpose, model order by purpose, model`;

    const config = {
      "채팅 모델": args.fake ? "가짜(--fake)" : process.env.LLM_CHAT_MODEL!,
      "추출·요약 모델": args.fake ? "가짜(--fake)" : process.env.LLM_EXTRACT_MODEL!,
      "채점 모델": args.fake ? "가짜(--fake)" : judgeModel,
      "채팅 프롬프트": CURRENT_PROMPT_VERSION,
      "추출 프롬프트": EXTRACT_PROMPT_VERSION,
      채점: JUDGE_PROMPT_VERSION,
      조건: conditions.join(", "),
      반복: `${reps}회`,
      "최근 대화 예산": `${historyBudget}토큰`,
      "시나리오·문항": `${scenarios.length}개 · ${scenarios.reduce((n, s) => n + s.probes.length, 0)}개`,
      "걸린 시간": `${Math.round((Date.now() - started) / 1000)}초`,
    };
    const date = new Date().toISOString();
    const report = renderReport({
      title: args.title || `평가 리포트 ${label}`,
      date,
      config,
      scenarios,
      results,
      pipelines,
      usage,
      reflections,
    });
    const dir = join(ROOT, "eval/reports");
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, `${label}.md`), report);
    writeFileSync(
      join(dir, `${label}.json`),
      `${JSON.stringify(
        { label, date, config, results, pipelines, usage, reflections, extracted },
        null,
        2,
      )}\n`,
    );
    log(`✔ eval/reports/${label}.md`);
  } finally {
    await sql.end();
  }
}

function log(msg: string) {
  console.log(msg);
}

main().then(
  () => process.exit(0),
  (error) => {
    console.error(error);
    process.exit(1);
  },
);
