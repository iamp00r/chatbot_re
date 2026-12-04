import { z } from "zod";

import { DIALOGUE_ROLES } from "@/lib/characters/example-dialogue";
import { countChars } from "@/lib/characters/fields";
import {
  STORY_TEXT_FIELDS,
  TAG_MAX_CHARS,
  TAG_MAX_COUNT,
  parseTags,
  type StoryTextKey,
} from "@/lib/stories/fields";

import { fitLines, fitText } from "./fit";

/**
 * AI 작품 초안(M2.5-3). 고른 등장 캐릭터 + 대충 쓴 설명 → 작품 칸(제목·소개·세계관·시작 상황·관계·인트로·태그).
 * 캐릭터와 작품은 따로 만든다(2026-12-04 사용자 결정). 폼에 채우기만 하고 저장은 사용자가 한다.
 */

export const STORY_DRAFT_SCHEMA_NAME = "story_draft_v1";

const line = z.object({
  role: z.enum(DIALOGUE_ROLES).describe("user=나(사용자), char=등장 캐릭터, narrator=상황 설명"),
  text: z.string(),
});

export const storyDraftSchema = z.object({
  title: z.string(),
  description: z.string(),
  worldSetting: z.string(),
  scenario: z.string(),
  relationship: z.string(),
  intro: z.array(line),
  tags: z.array(z.string()),
});

export type StoryDraft = z.infer<typeof storyDraftSchema>;

/** 지시문에 넣을 등장 캐릭터 정보(사용자 본인의 캐릭터) */
export type DraftCharacter = {
  name: string;
  tagline: string | null;
  appearance: string | null;
  personality: string | null;
  speechStyle: string | null;
  background: string | null;
  exampleDialogues: string | null;
};

const F = STORY_TEXT_FIELDS;

export const STORY_DRAFT_INSTRUCTIONS = `너는 AI 캐릭터 채팅 서비스의 작품(대화 시작 설정) 작가다.
작품은 사용자(나)와 <캐릭터> 한 명이 1:1로 이어 가는 이야기의 무대다. 사용자가 <설명>에 원하는 이야기를 대충 적는다(비어 있을 수도 있다).
캐릭터 설정과 설명을 바탕으로 작품 설정을 한국어로 완성한다.

원칙
- 캐릭터 설정과 모순되지 않게 쓴다. 캐릭터의 성격·말투는 이미 정해져 있으니 다시 적지 않는다.
- 설명이 비어 있거나 짧으면 캐릭터에게 어울리는 상황을 지어낸다.
- 전연령 서비스다. 성적인 묘사, 노골적 폭력, 미성년자 연애 설정은 넣지 않는다.
- 사용자(나)의 이름·외모·성격은 정하지 않는다(사용자가 대화할 때 페르소나로 정한다). '나', '당신'으로 부른다.

칸
- title: 작품 제목(${F.title.max}자 이내).
- description: 작품 보기 화면의 소개 한두 문장(${F.description.max}자 이내).
- worldSetting: 세계관. 시대, 장소, 이 세계만의 규칙(2~5문장).
- scenario: 대화가 시작되는 시점의 상황 한두 문장.
- relationship: 이 작품에서 나와 캐릭터가 어떤 사이인지 한두 문장.
- intro: 대화를 시작하면 처음 보이는 장면 3~6줄. narrator 줄로 장면을 열고 char 줄로 캐릭터가 나에게 말을 건다. user 줄은 넣지 않는다.
  - narrator 줄은 '-다'로 끝나는 평서문, char 줄은 대사만 쓰고 따옴표로 감싸지 않는다.
  - 캐릭터의 예시 대화와 같은 장면을 쓰지 않는다. 모두 합쳐 1,200자 이내.
- tags: 장르·분위기 태그 2~${TAG_MAX_COUNT}개(하나에 ${TAG_MAX_CHARS}자 이내, # 없이).`;

export function storyDraftPrompt(character: DraftCharacter, idea: string): string {
  const parts = [
    `이름: ${character.name}`,
    character.tagline && `한 줄 소개: ${character.tagline}`,
    character.appearance && `외형: ${character.appearance}`,
    character.personality && `성격: ${character.personality}`,
    character.speechStyle && `말투: ${character.speechStyle}`,
    character.background && `배경: ${character.background}`,
    character.exampleDialogues && `예시 대화:\n${character.exampleDialogues}`,
  ].filter(Boolean);
  return `<캐릭터>\n${parts.join("\n")}\n</캐릭터>\n\n<설명>\n${idea.trim()}\n</설명>`;
}

/** 초안 → 폼 값(캐릭터·공개 범위는 폼에 있는 값을 그대로 둔다). */
export function storyDraftToForm(draft: StoryDraft): Record<StoryTextKey | "tags", string> {
  const tags = parseTags(draft.tags.join(","))
    .filter((t) => countChars(t) <= TAG_MAX_CHARS)
    .slice(0, TAG_MAX_COUNT);
  return {
    title: fitText(draft.title, F.title.max, { singleLine: true }),
    description: fitText(draft.description, F.description.max),
    worldSetting: fitText(draft.worldSetting, F.worldSetting.max),
    scenario: fitText(draft.scenario, F.scenario.max),
    relationship: fitText(draft.relationship, F.relationship.max),
    intro: fitLines(draft.intro, F.intro.max),
    tags: tags.join(", "),
  };
}
