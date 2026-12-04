import { z } from "zod";

import { AXIS_LABEL, type Probe, type Scenario } from "./scenario";

/**
 * LLM 채점 (명세 §11 judge). 문항 하나의 답을 기준에 따라 0/1로 매긴다.
 * 채점자는 조건(A/B/C)을 모른다 — 답 글과 기준·정답 사실만 본다(블라인드).
 */
export const JUDGE_PROMPT_VERSION = "judge-v1";
export const JUDGE_SCHEMA_NAME = "eval_judge_v1";

export const judgeSchema = z.object({
  /** 판단 근거 한두 문장(먼저 쓰게 해서 판단이 근거를 따르게 한다) */
  reason: z.string(),
  pass: z.boolean(),
});
export type JudgeVerdict = z.infer<typeof judgeSchema>;

export function buildJudgePrompt(
  s: Pick<Scenario, "character" | "persona">,
  probe: Probe,
  reply: string,
): { instructions: string; prompt: string } {
  const char = s.character.name;
  const instructions = [
    "너는 롤플레이 채팅 평가자다. 캐릭터의 답 하나가 채점 기준을 만족하는지 통과(true)/실패(false)로 판정한다.",
    "- 기준에 적힌 것만 본다. 문장력·길이·재미는 점수에 넣지 않는다.",
    "- 정답 사실은 이전 대화에서 실제로 있었던 일이다. 답이 이와 어긋나는 사실을 지어내면 실패다.",
    "- 애매하면 실패로 판정한다(기준을 분명히 만족해야 통과).",
    "- reason에 근거를 한두 문장으로 먼저 쓰고, pass를 정한다.",
  ].join("\n");
  const parts = [
    `캐릭터: ${char} / 사용자: ${s.persona.name}`,
    `평가 축: ${AXIS_LABEL[probe.axis]}`,
  ];
  if (probe.axis === "persona") {
    parts.push(
      `<캐릭터_말투>\n${s.character.speech_style}\n</캐릭터_말투>`,
      `<예시_대화>\n${s.character.example_dialogues}\n</예시_대화>`,
    );
  }
  if (probe.facts.length) {
    parts.push(`<정답_사실>\n${probe.facts.map((f) => `- ${f}`).join("\n")}\n</정답_사실>`);
  }
  parts.push(
    `<채점_기준>\n${probe.pass}\n</채점_기준>`,
    `<사용자_대사>\n${probe.ask}\n</사용자_대사>`,
    `<캐릭터_답>\n${reply}\n</캐릭터_답>`,
  );
  return { instructions, prompt: parts.join("\n\n") };
}
