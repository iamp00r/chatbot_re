import "server-only";

import { isOwnStorageAvatarUrl } from "@/lib/characters/avatar";
import { currentChatModel, type CurrentChatModel } from "@/lib/chat/models";
import { toReplyState, type ReplyState } from "@/lib/chat/reply-state";
import { displayRoomTitle } from "@/lib/rooms/fields";
import { requireSupabaseEnv } from "@/lib/supabase/env";
import { createClient } from "@/lib/supabase/server";

/**
 * 채팅방 읽기. Supabase 서버 클라이언트(사용자 JWT)라 RLS(rooms_read: 방 주인만, messages: owns_room)가 적용된다.
 */

export type RoomCharacter = {
  id: string;
  name: string;
  avatarUrl: string | null;
  /** 지금 장면에 있는지(M3-4) */
  inScene: boolean;
};

export type RoomMessage = {
  id: string;
  seq: number;
  role: "user" | "character" | "narrator" | "system";
  characterId: string | null;
  content: string;
  variant: number;
  /** 상태창(M2-19). 캐릭터 답에만, 없으면 null */
  state: ReplyState | null;
  /** 같은 seq의 후보 전체(variant 순). 마지막 캐릭터 답에만 채운다(M1-7 스와이프) */
  variants?: { id: string; variant: number; content: string; state: ReplyState | null }[];
};

export type RoomView = {
  id: string;
  /** 화면에 보일 이름(정한 이름, 없으면 작품 제목) */
  title: string;
  /** 사용자가 정한 이름. 없으면 null(M1-11 이름 바꾸기 칸의 처음 값) */
  customTitle: string | null;
  storyId: string;
  storyTitle: string;
  /** 페르소나가 없으면 null(화면에서는 닉네임) */
  personaName: string | null;
  /** 페르소나 사진. 없거나 우리 버킷 주소가 아니면 null */
  personaAvatarUrl: string | null;
  /** 인트로 마지막 seq. 이 seq 이하는 다시 생성하지 않는다(M1-7) */
  introLastSeq: number;
  /** 이 방이 답할 모델(M1-15). 고른 게 없으면 기본 모델 */
  chatModel: CurrentChatModel;
  /** 내 말 뒤에 캐릭터가 이어 말할 횟수(M3-3, 0~3) */
  autoContinue: number;
  /** 등장 캐릭터(작품 순서) */
  characters: RoomCharacter[];
  messages: RoomMessage[];
  /** 좋아요한 답의 id(M1-18). 다른 후보로 넘겨도 표시가 맞게 방 전체를 읽는다 */
  likedMessageIds: string[];
};

type RoomRow = {
  id: string;
  title: string | null;
  story_id: string;
  intro_last_seq: number | string;
  chat_model: string | null;
  auto_continue: number | null;
  stories: { title: string; story_characters: { character_id: string; position: number }[] } | null;
  personas: { name: string; avatar_url: string | null } | null;
  room_participants: {
    character_id: string;
    in_scene: boolean;
    characters: { id: string; name: string; avatar_url: string | null } | null;
  }[];
};

const ROOM_SELECT =
  "id, title, story_id, intro_last_seq, chat_model, auto_continue, stories(title, story_characters(character_id, position)), personas(name, avatar_url), room_participants(character_id, in_scene, characters(id, name, avatar_url))";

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
  const [{ data: msgs, error: msgError }, { data: likes, error: likeError }] = await Promise.all([
    supabase
      .from("messages")
      .select("id, seq, variant, role, character_id, content, reply_state")
      .eq("room_id", roomId)
      .eq("is_selected", true)
      .is("deleted_at", null)
      .order("seq", { ascending: true }),
    supabase.from("feedback_events").select("message_id").eq("room_id", roomId).eq("kind", "like"),
  ]);
  if (msgError) throw new Error(`메시지를 읽지 못했습니다: ${msgError.message}`);
  if (likeError) throw new Error(`좋아요를 읽지 못했습니다: ${likeError.message}`);

  const messages: RoomMessage[] = (msgs ?? []).map((m) => ({
    id: m.id,
    seq: Number(m.seq),
    role: m.role as RoomMessage["role"],
    characterId: m.character_id,
    content: m.content,
    variant: Number(m.variant ?? 0),
    state: toReplyState(m.reply_state),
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
    title: displayRoomTitle(room.title, room.stories?.title ?? null),
    customTitle: room.title,
    storyId: room.story_id,
    storyTitle: room.stories?.title ?? "",
    personaName: room.personas?.name ?? null,
    personaAvatarUrl: safeAvatar(room.personas?.avatar_url),
    introLastSeq,
    chatModel: currentChatModel(room.chat_model),
    autoContinue: Number(room.auto_continue ?? 0),
    characters: sortByStory(room)
      .filter((p) => p.characters !== null)
      .map((p) => ({
        id: p.characters!.id,
        name: p.characters!.name,
        avatarUrl: safeAvatar(p.characters!.avatar_url),
        inScene: p.in_scene !== false,
      })),
    messages,
    likedMessageIds: (likes ?? [])
      .map((l: { message_id: string | null }) => l.message_id)
      .filter((id): id is string => !!id),
  };
}

/** 참여자를 작품의 등장 순서(position)로. 작품에서 빠진 캐릭터는 뒤로 */
function sortByStory(room: RoomRow) {
  const pos = new Map(
    (room.stories?.story_characters ?? []).map((sc) => [sc.character_id, sc.position]),
  );
  const at = (id: string) => pos.get(id) ?? Number.MAX_SAFE_INTEGER;
  return [...room.room_participants].sort(
    (a, b) =>
      at(a.character_id) - at(b.character_id) || a.character_id.localeCompare(b.character_id),
  );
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
    .select("id, variant, content, reply_state")
    .eq("room_id", roomId)
    .eq("seq", seq)
    .is("deleted_at", null)
    .order("variant", { ascending: true });
  if (error) throw new Error(`답 후보를 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map((v) => ({
    id: v.id,
    variant: Number(v.variant),
    content: v.content,
    state: toReplyState(v.reply_state),
  }));
}

export type RoomSummary = {
  id: string;
  title: string;
  personaName: string | null;
  lastMessageAt: string;
};

/** 이 작품으로 만든 내 채팅방(최근 대화 순). 전체 채팅방 목록은 `listMyRooms`(M1-11). */
export async function listMyRoomsForStory(userId: string, storyId: string): Promise<RoomSummary[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rooms")
    .select("id, title, last_message_at, personas(name)")
    .eq("owner_id", userId)
    .eq("story_id", storyId)
    .order("last_message_at", { ascending: false })
    .overrideTypes<
      {
        id: string;
        title: string | null;
        last_message_at: string;
        personas: { name: string } | null;
      }[],
      { merge: false }
    >();
  if (error) throw new Error(`채팅방 목록을 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map((r) => ({
    id: r.id,
    title: r.title ?? "채팅방",
    personaName: r.personas?.name ?? null,
    lastMessageAt: r.last_message_at,
  }));
}

export type RoomListItem = {
  id: string;
  /** 화면에 보일 이름(정한 이름, 없으면 작품 제목) */
  title: string;
  /** 사용자가 정한 이름. 없으면 null */
  customTitle: string | null;
  storyId: string;
  storyTitle: string;
  personaName: string | null;
  characterName: string | null;
  /** 우리 버킷 주소일 때만, 아니면 null */
  characterAvatarUrl: string | null;
  lastMessageAt: string;
  lastRole: RoomMessage["role"] | null;
  /** 마지막 메시지 앞부분(최대 120자) */
  lastContent: string | null;
};

type RoomListRow = {
  id: string;
  title: string | null;
  story_id: string;
  story_title: string | null;
  persona_name: string | null;
  character_name: string | null;
  character_avatar_url: string | null;
  last_message_at: string;
  last_role: string | null;
  last_content: string | null;
};

/**
 * 내 채팅방 목록(M1-11), 최근 대화 순. DB 함수 `list_my_rooms`(security invoker)가 마지막 메시지까지 한 번에 읽는다.
 */
export async function listMyRooms(limit = 100): Promise<RoomListItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase.rpc("list_my_rooms", { p_limit: limit });
  if (error) throw new Error(`채팅방 목록을 읽지 못했습니다: ${error.message}`);
  const { url: supabaseUrl } = requireSupabaseEnv();
  return ((data ?? []) as RoomListRow[]).map((r) => ({
    id: r.id,
    title: displayRoomTitle(r.title, r.story_title),
    customTitle: r.title,
    storyId: r.story_id,
    storyTitle: r.story_title ?? "",
    personaName: r.persona_name,
    characterName: r.character_name,
    characterAvatarUrl: isOwnStorageAvatarUrl(r.character_avatar_url, supabaseUrl)
      ? r.character_avatar_url
      : null,
    lastMessageAt: r.last_message_at,
    lastRole: (r.last_role as RoomMessage["role"] | null) ?? null,
    lastContent: r.last_content,
  }));
}

/** 기억 표 머리용: 내 방의 보이는 이름만(메시지는 읽지 않는다). 남의 방이면 null */
export async function getMyRoomTitle(
  userId: string,
  roomId: string,
): Promise<{ id: string; title: string } | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("rooms")
    .select("id, title, stories(title)")
    .eq("id", roomId)
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw new Error(`채팅방을 읽지 못했습니다: ${error.message}`);
  if (!data) return null;
  const row = data as unknown as {
    id: string;
    title: string | null;
    stories: { title: string } | null;
  };
  return { id: row.id, title: displayRoomTitle(row.title, row.stories?.title ?? null) };
}

/** 이 방 기억 기록(memory_ops)의 마지막 번호 — 새 기억 알림(M2-10)의 기준. 없으면 0 */
export async function latestMemoryOpId(roomId: string): Promise<number> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("memory_ops")
    .select("id")
    .eq("room_id", roomId)
    .order("id", { ascending: false })
    .limit(1);
  if (error) return 0;
  return Number(data?.[0]?.id ?? 0);
}
