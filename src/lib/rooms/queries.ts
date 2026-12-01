import "server-only";

import { isOwnStorageAvatarUrl } from "@/lib/characters/avatar";
import { requireSupabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

/**
 * 채팅방 읽기. Supabase 서버 클라이언트(사용자 JWT)라 RLS(rooms_read: 방 주인만, messages: owns_room)가 적용된다.
 */

export type RoomCharacter = { id: string; name: string; avatarUrl: string | null };

export type RoomMessage = {
  id: string;
  seq: number;
  role: "user" | "character" | "narrator" | "system";
  characterId: string | null;
  content: string;
  variant: number;
  /** 고친 시각(M1-8). 있으면 "수정됨" */
  editedAt: string | null;
  /** 같은 seq의 후보 전체(variant 순). 마지막 캐릭터 답에만 채운다(M1-7 스와이프) */
  variants?: { id: string; variant: number; content: string; editedAt: string | null }[];
};

export type RoomView = {
  id: string;
  title: string;
  storyId: string;
  storyTitle: string;
  /** 페르소나가 없으면 null(화면에서는 닉네임) */
  personaName: string | null;
  /** 페르소나 사진. 없거나 우리 버킷 주소가 아니면 null */
  personaAvatarUrl: string | null;
  /** 인트로 마지막 seq. 이 seq 이하는 다시 생성하지 않는다(M1-7) */
  introLastSeq: number;
  characters: RoomCharacter[];
  messages: RoomMessage[];
};

type RoomRow = {
  id: string;
  title: string | null;
  story_id: string;
  intro_last_seq: number | string;
  stories: { title: string } | null;
  personas: { name: string; avatar_url: string | null } | null;
  room_participants: {
    character_id: string;
    characters: { id: string; name: string; avatar_url: string | null } | null;
  }[];
};

const ROOM_SELECT =
  "id, title, story_id, intro_last_seq, stories(title), personas(name, avatar_url), room_participants(character_id, characters(id, name, avatar_url))";

export async function getMyRoom(userId: string, roomId: string): Promise<RoomView | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rooms")
    .select(ROOM_SELECT)
    .eq("id", roomId)
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw new Error(`채팅방을 읽지 못했습니다: ${error.message}`);
  if (!data) return null;
  const room = data as unknown as RoomRow;

  // 활성 경로: 되감기로 지운 것(deleted_at)과 고르지 않은 재생성 후보는 뺀다
  const { data: msgs, error: msgError } = await supabase
    .from("messages")
    .select("id, seq, variant, role, character_id, content, edited_at")
    .eq("room_id", roomId)
    .eq("is_selected", true)
    .is("deleted_at", null)
    .order("seq", { ascending: true });
  if (msgError) throw new Error(`메시지를 읽지 못했습니다: ${msgError.message}`);

  const messages: RoomMessage[] = (msgs ?? []).map((m) => ({
    id: m.id,
    seq: Number(m.seq),
    role: m.role as RoomMessage["role"],
    characterId: m.character_id,
    content: m.content,
    variant: Number(m.variant ?? 0),
    editedAt: m.edited_at ?? null,
  }));

  // 마지막이 모델이 만든 캐릭터 답이면 같은 seq의 후보를 모두 읽는다(스와이프)
  const introLastSeq = Number(room.intro_last_seq ?? 0);
  const last = messages.at(-1);
  if (last && last.role === "character" && last.seq > introLastSeq) {
    last.variants = await readVariants(supabase, roomId, last.seq);
  }

  // 아바타는 우리 Storage 버킷 주소만 그린다(avatar_url은 사용자가 PostgREST로 아무 주소나 넣을 수 있다)
  const { url: supabaseUrl } = requireSupabaseEnv();
  const safeAvatar = (url: string | null | undefined) =>
    isOwnStorageAvatarUrl(url, supabaseUrl) ? url! : null;

  return {
    id: room.id,
    title: room.title ?? room.stories?.title ?? "채팅방",
    storyId: room.story_id,
    storyTitle: room.stories?.title ?? "",
    personaName: room.personas?.name ?? null,
    personaAvatarUrl: safeAvatar(room.personas?.avatar_url),
    introLastSeq,
    characters: room.room_participants
      .map((p) => p.characters)
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .map((c) => ({ id: c.id, name: c.name, avatarUrl: safeAvatar(c.avatar_url) })),
    messages,
  };
}

export type RoomVariant = NonNullable<RoomMessage["variants"]>[number];

type ServerClient = Awaited<ReturnType<typeof createClient>>;

/** 한 seq의 후보 전체(variant 순, 지우지 않은 것) — 스와이프용(M1-7) */
export async function readVariants(
  supabase: ServerClient,
  roomId: string,
  seq: number,
): Promise<RoomVariant[]> {
  const { data, error } = await supabase
    .from("messages")
    .select("id, variant, content, edited_at")
    .eq("room_id", roomId)
    .eq("seq", seq)
    .is("deleted_at", null)
    .order("variant", { ascending: true });
  if (error) throw new Error(`답 후보를 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map((v) => ({
    id: v.id,
    variant: Number(v.variant),
    content: v.content,
    editedAt: v.edited_at ?? null,
  }));
}

export type RoomSummary = {
  id: string;
  title: string;
  personaName: string | null;
  createdAt: string;
};

/** 이 작품으로 만든 내 채팅방(최근 순). 전체 채팅방 목록은 M1-11. */
export async function listMyRoomsForStory(userId: string, storyId: string): Promise<RoomSummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rooms")
    .select("id, title, created_at, personas(name)")
    .eq("owner_id", userId)
    .eq("story_id", storyId)
    .order("created_at", { ascending: false })
    .overrideTypes<
      { id: string; title: string | null; created_at: string; personas: { name: string } | null }[],
      { merge: false }
    >();
  if (error) throw new Error(`채팅방 목록을 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map((r) => ({
    id: r.id,
    title: r.title ?? "채팅방",
    personaName: r.personas?.name ?? null,
    createdAt: r.created_at,
  }));
}
