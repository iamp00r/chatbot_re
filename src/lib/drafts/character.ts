import { z } from "zod";

import { DIALOGUE_ROLES } from "@/lib/characters/example-dialogue";
import { CHARACTER_FIELDS, type CharacterFieldKey } from "@/lib/characters/fields";

import { fitLines, fitText } from "./fit";

/**
 * AI 캐릭터 초안(M2.5-2). 대충 쓴 설명 → 캐릭터 칸 전부. 폼에 채워 넣기만 하고 저장은 사용자가 한다.
 * 순수 모듈: 스키마·지시문·결과 맞추기. 호출은 서버 액션(`src/app/characters/draft-actions.ts`)이 게이트웨이로.
 */

export const IDEA_MAX = 500;
export const CHARACTER_DRAFT_SCHEMA_NAME = "character_draft_v1";

const line = z.object({
  role: z.enum(DIALOGUE_ROLES).describe("user=나(사용자), char=이 캐릭터, narrator=상황 설명"),
  text: z.string(),
});

/** 모델이 채우는 모양. 예시 대화는 줄 배열(저장 형식의 머리표는 서버가 붙인다) */
export const characterDraftSchema = z.object({
  name: z.string().describe(`이름, ${CHARACTER_FIELDS.name.max}자 이내`),
  tagline: z.string().describe(`목록에 보일 한 줄 소개, ${CHARACTER_FIELDS.tagline.max}자 이내`),
  appearance: z.string(),
  personality: z.string(),
  speechStyle: z.string(),
  background: z.string(),
  rules: z.string(),
  exampleDialogue: z.array(line),
});

export type CharacterDraft = z.infer<typeof characterDraftSchema>;

export const CHARACTER_DRAFT_INSTRUCTIONS = `너는 AI 캐릭터 채팅 서비스의 캐릭터 설정 작가다.
사용자가 <설명>에 만들고 싶은 캐릭터를 대충 적는다. 그 설명을 바탕으로 채팅에 바로 쓸 수 있는 캐릭터 설정을 한국어로 완성한다.

원칙
- 설명에 적힌 것은 그대로 지킨다. 적히지 않은 부분은 설명과 어울리게 구체적으로 지어낸다(나이·생김새·습관·좋아하는 것 등).
- 전연령 서비스다. 성적인 묘사, 노골적 폭력, 미성년자 연애 설정은 넣지 않는다. 설명이 그런 쪽이면 전연령에 맞게 바꾼다.
- 칸마다 그 칸의 내용만 쓴다. 같은 내용을 여러 칸에 되풀이하지 않는다.

칸
- name: 이름(${CHARACTER_FIELDS.name.max}자 이내). 설명에 이름이 없으면 어울리는 이름을 짓는다.
- tagline: 목록에 보일 한 줄 소개(${CHARACTER_FIELDS.tagline.max}자 이내).
- appearance: 외형. 나이대, 키·체형, 머리, 옷차림, 눈에 띄는 특징(2~4문장).
- personality: 겉으로 보이는 성격과 속마음, 좋아하는 것과 싫어하는 것(3~5문장).
- speechStyle: 말투 요약 한두 문장(존댓말/반말, 버릇, 자주 쓰는 표현).
- background: 지금까지의 삶, 사는 곳, 하는 일, 사람들과의 관계(3~6문장). 대화에서 풀어 갈 거리(비밀이나 고민) 하나를 넣는다.
- rules: 대화 내내 꼭 지킬 설정 1~3개를 줄마다 하나씩.
- exampleDialogue: 평소 상황에서 사용자(user)와 이 캐릭터(char)가 주고받는 짧은 장면 5~8줄. 상황 설명은 narrator.
  - 첫 만남 장면은 피한다(작품의 첫 장면과 겹치지 않게). 이미 아는 사이의 평범한 하루.
  - char 줄은 이 캐릭터의 말투가 잘 드러나게, 대사만 쓰고 따옴표로 감싸지 않는다. 행동·표정은 narrator 줄에 '-다'로 끝나는 평서문으로 쓴다.
  - user 줄은 짧게. 사용자의 감정이나 행동을 길게 정하지 않는다.
  - 모두 합쳐 1,500자 이내.`;

export function characterDraftPrompt(idea: string): string {
  return `<설명>\n${idea.trim()}\n</설명>`;
}

/** 초안 → 폼 값. 칸 한도 안으로 맞춘다(넘으면 문장 끝에서 자르고, 예시 대화는 뒤 줄을 뺀다). */
export function characterDraftToForm(draft: CharacterDraft): Record<CharacterFieldKey, string> {
  const f = CHARACTER_FIELDS;
  return {
    name: fitText(draft.name, f.name.max, { singleLine: true }),
    tagline: fitText(draft.tagline, f.tagline.max, { singleLine: true }),
    appearance: fitText(draft.appearance, f.appearance.max),
    personality: fitText(draft.personality, f.personality.max),
    speechStyle: fitText(draft.speechStyle, f.speechStyle.max),
    background: fitText(draft.background, f.background.max),
    rules: fitText(draft.rules, f.rules.max),
    exampleDialogues: fitLines(draft.exampleDialogue, f.exampleDialogues.max),
  };
}
