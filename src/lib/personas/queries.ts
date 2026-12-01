import "server-only";

import { createClient } from "@/lib/supabase/server";

/**
 * 페르소나 읽기. Supabase 서버 클라이언트(사용자 JWT)로 읽으므로 RLS(personas_own)가 적용된다.
 * owner_id 조건은 의도를 드러내려고 함께 건다.
 */

export type Persona = {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  avatarUrl: string | null;
  /** 폼 key로 쓴다: 저장으로 값이 바뀌면 폼을 새로 만든다 */
  updatedAt: string;
};

type Row = {
  id: string;
  name: string;
  description: string | null;
  is_default: boolean;
  avatar_url: string | null;
  updated_at: string;
};

const COLUMNS = "id, name, description, is_default, avatar_url, updated_at";

function toPersona(r: Row): Persona {
  return {
    id: r.id,
    name: r.name,
    description: r.description,
    isDefault: r.is_default,
    avatarUrl: r.avatar_url,
    updatedAt: r.updated_at,
  };
}

/** 내 페르소나 목록: 기본이 맨 위, 나머지는 만든 순서. */
export async function listMyPersonas(userId: string): Promise<Persona[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("personas")
    .select(COLUMNS)
    .eq("owner_id", userId)
    .order("is_default", { ascending: false })
    .order("created_at", { ascending: true });
  if (error) throw new Error(`페르소나 목록을 읽지 못했습니다: ${error.message}`);
  return ((data ?? []) as Row[]).map(toPersona);
}

export async function getMyPersona(userId: string, id: string): Promise<Persona | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("personas")
    .select(COLUMNS)
    .eq("id", id)
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw new Error(`페르소나를 읽지 못했습니다: ${error.message}`);
  return data ? toPersona(data as Row) : null;
}
