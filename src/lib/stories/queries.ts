import "server-only";

import { isOwnStorageAvatarUrl } from "@/lib/characters/avatar";
import { requireSupabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

import type { StoryFormValues, StoryVisibility } from "./fields";

/**
 * 작품 읽기. Supabase 서버 클라이언트(사용자 JWT)로 읽으므로 RLS가 적용된다.
 * - 내 작품 목록·수정: 테이블을 owner_id 조건으로 읽는다.
 * - 작품 보기(공유 링크): public.shared_story(id) 함수. 남의 링크 공유 작품은 테이블 RLS로는 안 보이고
 *   이 함수로 id 하나씩만 열린다(목록으로 훑기 방지). 표시용 칸만 돌려준다.
 */

type CharacterRef = { id: string; name: string; avatarUrl: string | null };

export type StorySummary = {
  id: string;
  title: string;
  description: string | null;
  tags: string[];
  visibility: StoryVisibility;
  character: CharacterRef | null;
  updatedAt: string | null;
};

type SummaryRow = {
  id: string;
  title: string;
  description: string | null;
  tags: string[] | null;
  visibility: string;
  updated_at: string | null;
  story_characters: {
    characters: { id: string; name: string; avatar_url: string | null } | null;
  }[];
};

function toVisibility(v: string): StoryVisibility {
  return v === "unlisted" ? "unlisted" : "private";
}

export async function listMyStories(userId: string): Promise<StorySummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("stories")
    .select(
      "id, title, description, tags, visibility, updated_at, story_characters(characters(id, name, avatar_url))",
    )
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false })
    .overrideTypes<SummaryRow[], { merge: false }>();
  if (error) throw new Error(`작품 목록을 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map((r) => {
    const c = r.story_characters?.[0]?.characters ?? null;
    return {
      id: r.id,
      title: r.title,
      description: r.description,
      tags: r.tags ?? [],
      visibility: toVisibility(r.visibility),
      character: c ? { id: c.id, name: c.name, avatarUrl: c.avatar_url } : null,
      updatedAt: r.updated_at,
    };
  });
}

export type StoryDetail = StoryFormValues & { id: string; updatedAt: string | null };

type DetailRow = {
  id: string;
  title: string;
  description: string | null;
  world_setting: string | null;
  scenario: string | null;
  relationship: string | null;
  intro: string;
  intro_speaker_id: string | null;
  tags: string[] | null;
  visibility: string;
  updated_at: string | null;
  story_characters: { character_id: string; position: number }[];
};

/** 내 작품 하나(수정 화면용). 없거나 남의 것이면 null. */
export async function getMyStory(userId: string, id: string): Promise<StoryDetail | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("stories")
    .select(
      "id, title, description, world_setting, scenario, relationship, intro, intro_speaker_id, tags, visibility, updated_at, story_characters(character_id, position)",
    )
    .eq("id", id)
    .eq("owner_id", userId)
    .maybeSingle()
    .overrideTypes<DetailRow, { merge: false }>();
  if (error) throw new Error(`작품을 읽지 못했습니다: ${error.message}`);
  if (!data) return null;
  const characterId =
    [...(data.story_characters ?? [])].sort((a, b) => a.position - b.position)[0]?.character_id ??
    "";
  return {
    id: data.id,
    updatedAt: data.updated_at,
    title: data.title,
    description: data.description ?? "",
    worldSetting: data.world_setting ?? "",
    scenario: data.scenario ?? "",
    relationship: data.relationship ?? "",
    intro: data.intro,
    tags: (data.tags ?? []).join(", "),
    characterId,
    introSpeaker:
      data.intro_speaker_id && data.intro_speaker_id === characterId ? "char" : "narrator",
    visibility: toVisibility(data.visibility),
  };
}

/** 작품 폼의 등장 캐릭터 고르기용: 내 캐릭터(인트로 겹침 검사를 위해 예시 대화 포함). */
export type CharacterOption = {
  id: string;
  name: string;
  avatarUrl: string | null;
  exampleDialogues: string;
};

export async function listCharacterOptions(userId: string): Promise<CharacterOption[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("characters")
    .select("id, name, avatar_url, example_dialogues")
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false });
  if (error) throw new Error(`캐릭터 목록을 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map((c) => ({
    id: c.id,
    name: c.name,
    avatarUrl: c.avatar_url,
    exampleDialogues: c.example_dialogues ?? "",
  }));
}

export type SharedStory = {
  id: string;
  title: string;
  description: string | null;
  intro: string;
  introSpeakerId: string | null;
  tags: string[];
  visibility: StoryVisibility;
  isOwner: boolean;
  ownerNickname: string;
  characters: (CharacterRef & { tagline: string | null })[];
};

type SharedRow = {
  id: string;
  title: string;
  description: string | null;
  intro: string;
  intro_speaker_id: string | null;
  tags: string[];
  visibility: string;
  is_owner: boolean;
  owner_nickname: string;
  characters: { id: string; name: string; tagline: string | null; avatar_url: string | null }[];
};

/** 작품 보기: 내 작품, 링크 공유 작품, 공개·승인 작품. 볼 수 없으면 null. */
export async function getSharedStory(id: string): Promise<SharedStory | null> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("shared_story", { p_story_id: id });
  if (error) throw new Error(`작품을 읽지 못했습니다: ${error.message}`);
  const row = data as SharedRow | null;
  if (!row) return null;
  const { url: supabaseUrl } = requireSupabaseEnv();
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    intro: row.intro,
    introSpeakerId: row.intro_speaker_id,
    tags: row.tags ?? [],
    visibility: toVisibility(row.visibility),
    isOwner: row.is_owner,
    ownerNickname: row.owner_nickname,
    characters: (row.characters ?? []).map((c) => ({
      id: c.id,
      name: c.name,
      tagline: c.tagline,
      // 남이 넣은 주소일 수 있어 우리 Storage 주소만 그린다
      avatarUrl: isOwnStorageAvatarUrl(c.avatar_url, supabaseUrl) ? c.avatar_url : null,
    })),
  };
}
