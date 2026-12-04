import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { parse } from "yaml";
import { z } from "zod";

/**
 * 평가 시나리오 (명세 §11, M2-12). 한 파일 = 작품 하나 + 고정 대본 + 문항.
 *
 * 대본은 사용자·캐릭터 대사를 모두 고정으로 쓴다(시작 때 결정, 2026-12-04). 그래서 조건 A/B/C가 똑같은 대화를 보고,
 * 다른 것은 프롬프트에 들어가는 기억뿐이다. 기억(추출·요약)은 실제 파이프라인이 이 대본에서 만든다.
 */

/** 문항 6축 (명세 §11 "문항 종류") */
export const AXES = ["recall", "use", "bound", "update", "affect", "persona"] as const;
export type Axis = (typeof AXES)[number];

export const AXIS_LABEL: Record<Axis, string> = {
  recall: "기억(묻으면 답함)",
  use: "기억(스스로 씀)",
  bound: "경계(모르면 모름)",
  update: "갱신(지금 상태)",
  affect: "감정·관계",
  persona: "페르소나(말투)",
};

const text = z.string().trim().min(1);

const turnSchema = z
  .object({ u: text.optional(), c: text.optional() })
  .refine((t) => t.u !== undefined || t.c !== undefined, "u나 c 중 하나는 있어야 합니다");

const probeSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  axis: z.enum(AXES),
  /** 대본 끝에 이어 보내는 사용자 대사. 답을 암시하지 않게 쓴다 */
  ask: text,
  /** 채점 기준: 무엇이면 통과인지 */
  pass: text,
  /** 채점자에게 주는 정답 사실(대본 속 근거). 없으면 기준만 */
  facts: z.array(text).default([]),
  /** 대본에서 근거가 나온 턴 번호(1부터). 오래된 사실인지 리포트에 표시 */
  from_turn: z.number().int().positive().optional(),
});

export const scenarioSchema = z.object({
  id: z.string().regex(/^[a-z0-9-]+$/),
  title: text,
  /** 이 시나리오가 주로 재는 것(약속·관계 변화·세부 묘사) */
  theme: text,
  story: z.object({
    title: text,
    world: z.string().default(""),
    scenario: z.string().default(""),
    /** 인트로 줄(예시 대화 형식: {{narrator}}: / {{char}}: / {{user}}:) */
    intro: z.string().default(""),
  }),
  character: z.object({
    name: text,
    tagline: z.string().default(""),
    personality: z.string().default(""),
    speech_style: z.string().default(""),
    background: z.string().default(""),
    example_dialogues: text,
    relationship: z.string().default(""),
  }),
  persona: z.object({ name: text, description: z.string().default("") }),
  turns: z.array(turnSchema).min(10),
  probes: z.array(probeSchema).min(1),
});

export type Scenario = z.infer<typeof scenarioSchema>;
export type Probe = Scenario["probes"][number];

export type ScriptLine = { role: "user" | "character"; content: string };

/** 대본 → 메시지 줄(u 다음 c 순서). 턴 번호는 1부터, 줄 번호와 다르다 */
export function scriptLines(s: Pick<Scenario, "turns">): ScriptLine[] {
  return s.turns.flatMap((t) => [
    ...(t.u ? [{ role: "user" as const, content: t.u }] : []),
    ...(t.c ? [{ role: "character" as const, content: t.c }] : []),
  ]);
}

export function parseScenario(raw: string, file = "scenario"): Scenario {
  const parsed = scenarioSchema.safeParse(parse(raw));
  if (!parsed.success) {
    throw new Error(`${file}: ${z.prettifyError(parsed.error)}`);
  }
  const ids = new Set<string>();
  for (const p of parsed.data.probes) {
    if (ids.has(p.id)) throw new Error(`${file}: 문항 id가 겹칩니다 (${p.id})`);
    ids.add(p.id);
    if (p.from_turn && p.from_turn > parsed.data.turns.length) {
      throw new Error(`${file}: ${p.id}의 from_turn(${p.from_turn})이 대본보다 깁니다`);
    }
  }
  return parsed.data;
}

export function loadScenarios(dir: string, only?: string[]): Scenario[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith(".yaml"))
    .sort()
    .map((f) => parseScenario(readFileSync(join(dir, f), "utf8"), f))
    .filter((s) => !only?.length || only.includes(s.id));
}
