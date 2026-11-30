import "server-only";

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
};

export type RoomView = {
  id: string;
  title: string;
  storyId: string;
  storyTitle: string;
  /** 페르소나가 없으면 null(화면에서는 닉네임) */
  personaName: string | null;
  characters: RoomCharacter[];
  messages: RoomMessage[];
};

type RoomRow = {
  id: string;
  title: string | null;
  story_id: string;
  stories: { title: string } | null;
  personas: { name: string } | null;
  room_participants: {
    character_id: string;
    characters: { id: string; name: string; avatar_url: string | null } | null;
  }[];
};

const ROOM_SELECT =
  "id, title, story_id, stories(title), personas(name), room_participants(character_id, characters(id, name, avatar_url))";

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
    .select("id, seq, role, character_id, content")
    .eq("room_id", roomId)
    .eq("is_selected", true)
    .is("deleted_at", null)
    .order("seq", { ascending: true });
  if (msgError) throw new Error(`메시지를 읽지 못했습니다: ${msgError.message}`);

  return {
    id: room.id,
    title: room.title ?? room.stories?.title ?? "채팅방",
    storyId: room.story_id,
    storyTitle: room.stories?.title ?? "",
    personaName: room.personas?.name ?? null,
    characters: room.room_participants
      .map((p) => p.characters)
      .filter((c): c is NonNullable<typeof c> => c !== null)
      .map((c) => ({ id: c.id, name: c.name, avatarUrl: c.avatar_url })),
    messages: (msgs ?? []).map((m) => ({
      id: m.id,
      seq: Number(m.seq),
      role: m.role as RoomMessage["role"],
      characterId: m.character_id,
      content: m.content,
    })),
  };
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
