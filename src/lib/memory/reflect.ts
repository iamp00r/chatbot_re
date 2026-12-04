import type { LanguageModel } from "ai";

import { generateStructured } from "@/lib/llm/gateway";
import type { LogWriter } from "@/lib/llm/log";

import {
  buildReflectPrompt,
  cleanReflection,
  REFLECT_PROMPT_VERSION,
  REFLECT_SCHEMA_NAME,
  reflectResultSchema,
} from "./prompts/reflect";
import type { MemorySource, SourceMemory } from "./retrieve";
import { summaryModelId } from "./summary";

/**
 * 성찰 (M2-20, 명세 §6.8). 마지막 성찰 뒤 쌓인 기억의 중요도 합이 기준을 넘으면 "지금의 캐릭터" 1~3줄을 새로 쓴다.
 * 이 파일은 DB를 모른다 — 기억 재료(MemorySource)를 받아 판단·생성만 한다.
 */

/** 성찰을 다시 쓰는 기준: 마지막 성찰 뒤 쌓인 기억 중요도 합 (Generative Agents는 150, 우리 기억은 굵어서 30으로 시작) */
export const REFLECT_THRESHOLD = 30;
/** 프롬프트에 넣을 기억 수 상한(중요도순) */
export const REFLECT_MEMORY_LIMIT = 24;

export type Reflection = { lines: string[]; memoryIds: string[]; uptoSeq: number };

const lastSeq = (m: SourceMemory) => (m.sourceSeqs.length ? Math.max(...m.sourceSeqs) : 0);

/** 마지막 성찰(uptoSeq) 뒤에 근거가 생긴 기억 */
export function memoriesSince(source: MemorySource, uptoSeq: number): SourceMemory[] {
  return source.memories.filter((m) => lastSeq(m) > uptoSeq);
}

export function reflectionDue(
  source: MemorySource,
  uptoSeq: number,
  threshold = REFLECT_THRESHOLD,
): boolean {
  return memoriesSince(source, uptoSeq).reduce((n, m) => n + m.importance, 0) >= threshold;
}

export type ReflectDeps = {
  ownerId: string;
  roomId: string;
  model?: LanguageModel;
  logWriter?: LogWriter;
};

/**
 * 성찰 한 번. 이전 성찰 뒤 기억(중요도순 상한) + 지금 관계 → LLM 1회(구조화) → 근거가 있는 줄만.
 * 줄이 하나도 안 남으면 null(이전 성찰을 그대로 쓴다).
 */
export async function generateReflection(
  deps: ReflectDeps,
  source: MemorySource,
  character: { name: string; personality: string; speechStyle: string },
  userName: string,
  previous: Reflection | null,
): Promise<Reflection | null> {
  const all = memoriesSince(source, previous?.uptoSeq ?? 0);
  const since = [...all]
    .sort((a, b) => b.importance - a.importance || lastSeq(b) - lastSeq(a))
    .slice(0, REFLECT_MEMORY_LIMIT);
  if (!since.length) return null;
  const refs = new Map(since.map((m, i) => [`M${i + 1}`, m.id]));
  const nameOf = new Map(source.nodes.map((n) => [n.id, n.name]));
  const prompt = buildReflectPrompt({
    character,
    userName,
    previous: previous?.lines ?? [],
    memories: since.map((m, i) => ({
      ref: `M${i + 1}`,
      content: m.content,
      kind: m.kind,
      importance: m.importance,
    })),
    edges: source.edges.map((e) => ({
      from: nameOf.get(e.src) ?? "?",
      to: nameOf.get(e.dst) ?? "?",
      relation: e.relation,
      affinity: e.affinity,
    })),
  });
  const { object } = await generateStructured(
    {
      purpose: "summarize",
      logPurpose: "reflect",
      ownerId: deps.ownerId,
      roomId: deps.roomId,
      model: deps.model,
      logWriter: deps.logWriter,
      useModel: deps.model ? undefined : summaryModelId(),
    },
    {
      instructions: prompt.instructions,
      prompt: prompt.prompt,
      schema: reflectResultSchema,
      schemaName: `${REFLECT_SCHEMA_NAME}:${REFLECT_PROMPT_VERSION}`,
      reasoning: "low",
      maxOutputTokens: 1024,
    },
  );
  const { lines, memoryIds } = cleanReflection(object, refs);
  if (!lines.length) return null;
  return { lines, memoryIds, uptoSeq: Math.max(...all.map(lastSeq)) };
}
