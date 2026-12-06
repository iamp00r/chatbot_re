"use server";

import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { checkLimits, dailyTokenLimit, DRAFT_PER_MINUTE_LIMIT } from "@/lib/chat/limits";
import { getTodayUsage } from "@/lib/chat/turn";
import type { CharacterFieldKey } from "@/lib/characters/fields";
import {
  CHARACTER_DRAFT_INSTRUCTIONS,
  CHARACTER_DRAFT_SCHEMA_NAME,
  IDEA_MAX,
  characterDraftPrompt,
  characterDraftSchema,
  characterDraftToForm,
} from "@/lib/drafts/character";
import {
  STORY_DRAFT_INSTRUCTIONS,
  STORY_DRAFT_SCHEMA_NAME,
  storyDraftPrompt,
  storyDraftSchema,
  storyDraftToForm,
  type StoryDraftForm,
} from "@/lib/drafts/story";
import { generateStructured, type CallContext } from "@/lib/llm/gateway";
import { MAX_STORY_CHARACTERS } from "@/lib/stories/fields";
import { createClient } from "@/lib/supabase/server";

/**
 * AI 초안(M2.5-2·3). 설명 → 폼 값. **저장하지 않는다** — 화면이 폼에 채우고, 사용자가 고쳐서 저장한다.
 * - 게이트웨이(`generateStructured`)로 불러 generation_logs에 `draft`로 남는다(채팅 모델, 새 환경 변수 없음).
 * - 일일 토큰 한도는 채팅과 같이, 분당 횟수는 초안만 따로 5회.
 * 서버 액션은 누구나 직접 부를 수 있는 공개 엔드포인트라 로그인·입력·소유권을 여기서 다시 확인한다.
 */

export type DraftResult<T> = { ok: true; values: T } | { ok: false; error: string };

const ideaSchema = z
  .string()
  .transform((v) => v.trim())
  .refine((v) => Array.from(v).length <= IDEA_MAX, `설명은 ${IDEA_MAX}자 이하로 적어 주세요.`);

/** 초안 생성에 쓰는 공통 설정: 채팅 모델, 추론 낮게(속도·비용), 출력 상한 */
const DRAFT_INPUT = { maxOutputTokens: 4096, reasoning: "low" as const };

async function limitError(): Promise<string | null> {
  const supabase = await createClient();
  const now = new Date();
  const limit = checkLimits(await getTodayUsage(supabase, now), now, dailyTokenLimit(), {
    purpose: "draft",
    perMinute: DRAFT_PER_MINUTE_LIMIT,
  });
  return limit.ok ? null : limit.message;
}

function ctxFor(ownerId: string): CallContext {
  return { purpose: "chat", logPurpose: "draft", ownerId };
}

const FAILED = "초안을 만들지 못했어요. 잠시 뒤 다시 시도하세요.";

/** 대충 쓴 설명 → 캐릭터 칸 전부(M2.5-2). 설명은 꼭 있어야 한다. */
export async function draftCharacter(
  rawIdea: string,
): Promise<DraftResult<Record<CharacterFieldKey, string>>> {
  const { user } = await requireProfile();
  const idea = ideaSchema.safeParse(rawIdea);
  if (!idea.success) return { ok: false, error: idea.error.issues[0].message };
  if (idea.data === "") return { ok: false, error: "만들고 싶은 캐릭터를 한두 줄 적어 주세요." };

  const limited = await limitError();
  if (limited) return { ok: false, error: limited };

  try {
    const { object } = await generateStructured(ctxFor(user.id), {
      instructions: CHARACTER_DRAFT_INSTRUCTIONS,
      prompt: characterDraftPrompt(idea.data),
      schema: characterDraftSchema,
      schemaName: CHARACTER_DRAFT_SCHEMA_NAME,
      ...DRAFT_INPUT,
    });
    return { ok: true, values: characterDraftToForm(object) };
  } catch (error) {
    console.error("[drafts] 캐릭터 초안 실패", error);
    return { ok: false, error: FAILED };
  }
}

/**
 * 고른 내 캐릭터들(순서대로, 1~4명) + 설명(비워도 됨) → 작품 칸(M2.5-3, M3-1). 캐릭터는 내 것만(사용자 JWT, owner 조건).
 * 등장 캐릭터·공개 범위는 폼 값을 그대로 둔다. 관계는 캐릭터마다 순서대로 돌려준다.
 */
export async function draftStory(
  characterIds: string[],
  rawIdea: string,
): Promise<DraftResult<StoryDraftForm>> {
  const { user } = await requireProfile();
  const ids = z.array(z.uuid()).min(1).max(MAX_STORY_CHARACTERS).safeParse(characterIds);
  if (!ids.success) {
    return { ok: false, error: "등장 캐릭터를 먼저 골라 주세요." };
  }
  const idea = ideaSchema.safeParse(rawIdea);
  if (!idea.success) return { ok: false, error: idea.error.issues[0].message };

  const supabase = await createClient();
  const { data: rows, error } = await supabase
    .from("characters")
    .select(
      "id, name, tagline, appearance, personality, speech_style, background, example_dialogues",
    )
    .in("id", ids.data)
    .eq("owner_id", user.id);
  if (error) {
    console.error("[drafts] 캐릭터 읽기 실패", error);
    return { ok: false, error: FAILED };
  }
  const cast = ids.data.flatMap((id) => (rows ?? []).filter((r) => r.id === id));
  if (cast.length !== ids.data.length) return { ok: false, error: "등장 캐릭터를 찾을 수 없어요." };

  const limited = await limitError();
  if (limited) return { ok: false, error: limited };

  try {
    const { object } = await generateStructured(ctxFor(user.id), {
      instructions: STORY_DRAFT_INSTRUCTIONS,
      prompt: storyDraftPrompt(
        cast.map((character) => ({
          name: character.name,
          tagline: character.tagline,
          appearance: character.appearance,
          personality: character.personality,
          speechStyle: character.speech_style,
          background: character.background,
          exampleDialogues: character.example_dialogues,
        })),
        idea.data,
      ),
      schema: storyDraftSchema,
      schemaName: STORY_DRAFT_SCHEMA_NAME,
      ...DRAFT_INPUT,
    });
    return {
      ok: true,
      values: storyDraftToForm(
        object,
        cast.map((c) => c.name),
      ),
    };
  } catch (err) {
    console.error("[drafts] 작품 초안 실패", err);
    return { ok: false, error: FAILED };
  }
}
