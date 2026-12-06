import "server-only";

import { isOwnStorageAvatarUrl } from "@/lib/characters/avatar";
import { requireSupabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

import type { StoryFormValues, StoryVisibility } from "./fields";

/**
 * 작품 읽기. Supabase 서버 클라이언트(사용자 JWT)로 읽으므로 RLS가 적용된다.
 * - 내 작품 목록·수정: 테이블을 owner_id 조건으로 읽는다. 기본(공식) 작품은 owner_id is null.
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
  /** 첫 등장 캐릭터(목록 아바타) */
  character: CharacterRef | null;
  /** 등장 캐릭터 모두(순서대로, M3-1) */
  characters: CharacterRef[];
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
    position: number;
    characters: { id: string; name: string; avatar_url: string | null } | null;
  }[];
};

function toVisibility(v: string): StoryVisibility {
  return v === "unlisted" ? "unlisted" : "private";
}

const SUMMARY_COLUMNS =
  "id, title, description, tags, visibility, updated_at, story_characters(position, characters(id, name, avatar_url))";

export async function listMyStories(userId: string): Promise<StorySummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("stories")
    .select(SUMMARY_COLUMNS)
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false })
    .overrideTypes<SummaryRow[], { merge: false }>();
  if (error) throw new Error(`작품 목록을 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map(toSummary);
}

/**
 * 기본(공식) 작품(M2.5-1): owner_id가 비어 있는 작품. 모든 사용자에게 보이고 대화를 시작할 수 있다.
 * id 순서(시드에서 정한 순서, `src/lib/official/content.ts`) — 같은 마이그레이션에서 들어가 만든 시각이 같다.
 * 홈에는 visibility가 public인 것만(M3-A: 1:1 작품 2개는 둘이 함께 나오는 작품으로 합치면서 unlisted로 내렸다.
 * 이미 만든 방·작품 주소는 그대로 열린다).
 */
export async function listOfficialStories(): Promise<StorySummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("stories")
    .select(SUMMARY_COLUMNS)
    .is("owner_id", null)
    .eq("visibility", "public")
    .order("id", { ascending: true })
    .overrideTypes<SummaryRow[], { merge: false }>();
  if (error) throw new Error(`기본 작품을 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map(toSummary);
}

function toSummary(r: SummaryRow): StorySummary {
  const characters = [...(r.story_characters ?? [])]
    .sort((a, b) => a.position - b.position)
    .flatMap((sc) =>
      sc.characters
        ? [{ id: sc.characters.id, name: sc.characters.name, avatarUrl: sc.characters.avatar_url }]
        : [],
    );
  return {
    id: r.id,
    title: r.title,
    description: r.description,
    tags: r.tags ?? [],
    visibility: toVisibility(r.visibility),
    character: characters[0] ?? null,
    characters,
    updatedAt: r.updated_at,
  };
}

export type StoryDetail = StoryFormValues & { id: string; updatedAt: string | null };

type DetailRow = {
  id: string;
  title: string;
  description: string | null;
  world_setting: string | null;
  scenario: string | null;
  intro: string;
  tags: string[] | null;
  visibility: string;
  updated_at: string | null;
  story_characters: { character_id: string; position: number; relationship: string | null }[];
};

/** 내 작품 하나(수정 화면용). 없거나 남의 것이면 null. */
export async function getMyStory(userId: string, id: string): Promise<StoryDetail | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("stories")
    .select(
      "id, title, description, world_setting, scenario, intro, tags, visibility, updated_at, story_characters(character_id, position, relationship)",
    )
    .eq("id", id)
    .eq("owner_id", userId)
    .maybeSingle()
    .overrideTypes<DetailRow, { merge: false }>();
  if (error) throw new Error(`작품을 읽지 못했습니다: ${error.message}`);
  if (!data) return null;
  // 등장 캐릭터는 순서(position)대로 — 인트로의 `{{char2}}`가 두 번째 캐릭터다
  const cast = [...(data.story_characters ?? [])]
    .sort((a, b) => a.position - b.position || a.character_id.localeCompare(b.character_id))
    .map((c) => ({ characterId: c.character_id, relationship: c.relationship ?? "" }));
  return {
    id: data.id,
    updatedAt: data.updated_at,
    title: data.title,
    description: data.description ?? "",
    worldSetting: data.world_setting ?? "",
    scenario: data.scenario ?? "",
    intro: data.intro,
    tags: (data.tags ?? []).join(", "),
    cast,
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
  tags: string[];
  visibility: StoryVisibility;
  isOwner: boolean;
  /** 기본(공식) 작품: 누구나 대화를 시작, 아무도 못 고침(M2.5-1) */
  isOfficial: boolean;
  /** 공식 작품은 만든 사람이 없어 null */
  ownerNickname: string | null;
  characters: (CharacterRef & { tagline: string | null })[];
};

type SharedRow = {
  id: string;
  title: string;
  description: string | null;
  intro: string;
  tags: string[];
  visibility: string;
  is_owner: boolean;
  is_official?: boolean;
  owner_nickname: string | null;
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
    tags: row.tags ?? [],
    visibility: toVisibility(row.visibility),
    isOwner: row.is_owner,
    isOfficial: row.is_official === true,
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
