import "server-only";

import { createClient } from "@/lib/supabase/server";

import type { CharacterFieldKey } from "./fields";

/**
 * 캐릭터 읽기. Supabase 서버 클라이언트(사용자 JWT)로 읽으므로 RLS(characters_read)가 적용된다.
 * owner_id 조건은 "내 캐릭터"만 원한다는 의도를 드러내려고 함께 건다(공개 캐릭터는 RLS상 보이지만 여기서는 제외).
 */

export type CharacterSummary = {
  id: string;
  name: string;
  tagline: string | null;
  avatarUrl: string | null;
  updatedAt: string | null;
};

export type CharacterDetail = Record<CharacterFieldKey, string> & {
  id: string;
  avatarUrl: string | null;
  /** 폼 key로 쓴다: 저장으로 값이 바뀌면 폼을 새로 만든다(숨겨 둔 화면이 옛 값을 들고 있지 않게) */
  updatedAt: string | null;
};

const DETAIL_COLUMNS =
  "id, name, tagline, avatar_url, updated_at, appearance, personality, speech_style, background, rules, example_dialogues, pronoun";

type DetailRow = {
  id: string;
  name: string;
  tagline: string | null;
  avatar_url: string | null;
  updated_at: string | null;
  appearance: string | null;
  personality: string | null;
  speech_style: string | null;
  background: string | null;
  rules: string | null;
  example_dialogues: string | null;
  pronoun: string | null;
};

export async function listMyCharacters(userId: string): Promise<CharacterSummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("characters")
    .select("id, name, tagline, avatar_url, updated_at")
    .eq("owner_id", userId)
    .order("updated_at", { ascending: false });
  if (error) throw new Error(`캐릭터 목록을 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    tagline: r.tagline,
    avatarUrl: r.avatar_url,
    updatedAt: r.updated_at,
  }));
}

/** 내 캐릭터 하나. 없거나 남의 것이면 null. */
export async function getMyCharacter(userId: string, id: string): Promise<CharacterDetail | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("characters")
    .select(DETAIL_COLUMNS)
    .eq("id", id)
    .eq("owner_id", userId)
    .maybeSingle<DetailRow>();
  if (error) throw new Error(`캐릭터를 읽지 못했습니다: ${error.message}`);
  if (!data) return null;
  return {
    id: data.id,
    avatarUrl: data.avatar_url,
    updatedAt: data.updated_at,
    name: data.name,
    tagline: data.tagline ?? "",
    appearance: data.appearance ?? "",
    personality: data.personality ?? "",
    speechStyle: data.speech_style ?? "",
    background: data.background ?? "",
    rules: data.rules ?? "",
    exampleDialogues: data.example_dialogues ?? "",
    pronoun: data.pronoun ?? "",
  };
}
