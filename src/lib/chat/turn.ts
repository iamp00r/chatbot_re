import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { parseMemorySource, type MemorySource } from "@/lib/memory/retrieve";

import type { PromptCharacter, PromptInput, PromptMessage } from "./prompt-builder";
import { toReplyState, type ReplyState } from "./reply-state";
import { startOfKstDay, type UsageRow } from "./limits";
import {
  computePreferences,
  NO_PREFERENCES,
  PREFERENCE_WINDOW,
  ROOM_STYLE_WINDOW,
  sortFeedback,
  type FeedbackEvent,
  type LearnedPreferences,
} from "./preferences";

/**
 * 채팅 한 턴에 필요한 데이터 읽기·쓰기 (명세서 §5.1). 모두 사용자 JWT의 Supabase 클라이언트로 하므로
 * RLS(방 주인만)가 그대로 적용된다. 쿼리마다 owner_id도 함께 걸어 의도를 드러낸다.
 */

/** 프롬프트에 넣을 최근 메시지를 DB에서 몇 개까지 읽을지. 토큰 예산으로 다시 고른다 */
export const HISTORY_FETCH_LIMIT = 80;

export type TurnRoom = {
  id: string;
  storyId: string;
  personaId: string | null;
  /** 이 방이 고른 모델(M1-15). null이면 기본 모델. 허용 목록 검사는 `roomChatModel`이 한다 */
  chatModel: string | null;
  /** 내 말 뒤에 이어 말할 횟수(M3-3, 0~3). 화면이 이 횟수만큼 continue를 보낸다 */
  autoContinue: number;
};

export async function getOwnedRoom(
  supabase: SupabaseClient,
  userId: string,
  roomId: string,
): Promise<TurnRoom | null> {
  const { data, error } = await supabase
    .from("rooms")
    .select("id, story_id, persona_id, chat_model, auto_continue")
    .eq("id", roomId)
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw new Error(`채팅방을 읽지 못했습니다: ${error.message}`);
  if (!data) return null;
  return {
    id: data.id,
    storyId: data.story_id,
    personaId: data.persona_id,
    chatModel: data.chat_model ?? null,
    autoContinue: Number(data.auto_continue ?? 0),
  };
}

/** 오늘(한국 시간) 이 사용자 채팅방들의 LLM 사용 기록 (RLS: 내 방 로그만 보인다) */
export async function getTodayUsage(supabase: SupabaseClient, now: Date): Promise<UsageRow[]> {
  const { data, error } = await supabase
    .from("generation_logs")
    .select("purpose, input_tokens, output_tokens, created_at")
    .gte("created_at", startOfKstDay(now).toISOString());
  if (error) throw new Error(`사용량을 읽지 못했습니다: ${error.message}`);
  return (data ?? []).map((r) => ({
    purpose: r.purpose,
    inputTokens: r.input_tokens,
    outputTokens: r.output_tokens,
    createdAt: r.created_at,
  }));
}

type CharacterRow = {
  id: string;
  name: string;
  tagline: string | null;
  appearance: string | null;
  personality: string | null;
  speech_style: string | null;
  background: string | null;
  rules: string | null;
  example_dialogues: string | null;
};

/** 등장 캐릭터 한 명 + 이 방에서의 장면 참여·수다 정도(room_participants, M3) */
export type CastMember = PromptCharacter & { inScene: boolean; talkativeness: number };

export type TurnContext = Omit<PromptInput, "history" | "historyBudget"> & {
  history: PromptMessage[];
  /** 등장 캐릭터 모두(작품 순서). speaker는 첫 캐릭터 — 실제 화자는 생성 API가 고른다(`speaker.ts`) */
  cast: CastMember[];
};

/**
 * 프롬프트 재료를 읽는다: 작품, 등장 캐릭터(+ 방의 장면 참여자), 페르소나, 최근 메시지.
 * 등장 캐릭터는 작품의 story_characters(position 순)에서 읽는다. 관계 칸이 거기 있기 때문이다.
 * 장면 참여·수다 정도는 방의 room_participants(M3-4). 행이 없는 캐릭터(작품을 나중에 고친 경우)는 장면 밖으로 본다.
 */
export async function loadTurnContext(
  supabase: SupabaseClient,
  room: TurnRoom,
  nickname: string,
): Promise<TurnContext | null> {
  const [storyRes, linksRes, personaRes, messagesRes, partsRes] = await Promise.all([
    supabase
      .from("stories")
      .select("id, title, world_setting, scenario")
      .eq("id", room.storyId)
      .maybeSingle(),
    supabase
      .from("story_characters")
      .select("character_id, position, relationship")
      .eq("story_id", room.storyId)
      .order("position", { ascending: true }),
    room.personaId
      ? supabase.from("personas").select("name, description").eq("id", room.personaId).maybeSingle()
      : Promise.resolve({ data: null, error: null }),
    supabase
      .from("messages")
      .select("seq, role, character_id, content, edited_at, reply_state")
      .eq("room_id", room.id)
      .eq("is_selected", true)
      .is("deleted_at", null)
      .order("seq", { ascending: false })
      .limit(HISTORY_FETCH_LIMIT),
    supabase
      .from("room_participants")
      .select("character_id, in_scene, talkativeness")
      .eq("room_id", room.id),
  ]);
  for (const res of [storyRes, linksRes, personaRes, messagesRes, partsRes]) {
    if (res.error) throw new Error(`대화 재료를 읽지 못했습니다: ${res.error.message}`);
  }
  if (!storyRes.data) return null;

  const links = (linksRes.data ?? []) as {
    character_id: string;
    position: number;
    relationship: string | null;
  }[];
  if (links.length === 0) return null;

  const { data: chars, error: charError } = await supabase
    .from("characters")
    .select(
      "id, name, tagline, appearance, personality, speech_style, background, rules, example_dialogues",
    )
    .in(
      "id",
      links.map((l) => l.character_id),
    );
  if (charError) throw new Error(`캐릭터를 읽지 못했습니다: ${charError.message}`);
  const byId = new Map(((chars ?? []) as CharacterRow[]).map((c) => [c.id, c]));

  const parts = new Map(
    (
      (partsRes.data ?? []) as { character_id: string; in_scene: boolean; talkativeness: number }[]
    ).map((p) => [p.character_id, p]),
  );
  const cast: CastMember[] = links.flatMap((l): CastMember[] => {
    const c = byId.get(l.character_id);
    if (!c) return [];
    const part = parts.get(c.id);
    return [
      {
        id: c.id,
        name: c.name,
        tagline: c.tagline,
        appearance: c.appearance,
        personality: c.personality,
        speechStyle: c.speech_style,
        background: c.background,
        rules: c.rules,
        exampleDialogues: c.example_dialogues,
        relationship: l.relationship,
        inScene: part?.in_scene ?? false,
        talkativeness: Number(part?.talkativeness ?? 0.5),
      },
    ];
  });
  const [speaker, ...others] = cast;
  if (!speaker) return null;

  const persona = personaRes.data as { name: string; description: string | null } | null;
  const story = storyRes.data as {
    title: string;
    world_setting: string | null;
    scenario: string | null;
  };

  const history = (
    (messagesRes.data ?? []) as {
      seq: number | string;
      role: PromptMessage["role"];
      character_id: string | null;
      content: string;
      edited_at: string | null;
      reply_state: unknown;
    }[]
  )
    .map((m) => ({
      seq: Number(m.seq),
      role: m.role,
      characterId: m.character_id,
      content: m.content,
      // 사용자가 고친 답은 형식 감지(M1-14)의 신호
      edited: m.edited_at !== null,
      // 상태창(M2-19): 프롬프트 v3이 화자의 지난 답 앞에 다시 넣는다
      state: toReplyState(m.reply_state),
    }))
    .reverse();

  return {
    story: { title: story.title, worldSetting: story.world_setting, scenario: story.scenario },
    speaker,
    others,
    user: persona
      ? { name: persona.name, description: persona.description }
      : { name: nickname, description: null },
    history,
    cast,
  };
}

export type BeginTurnResult = {
  userMessageId: string | null;
  userSeq: number | null;
  replySeq: number;
};

/** DB 함수 begin_turn: 사용자 메시지 저장 + 답장 seq 예약 (한 트랜잭션) */
export async function beginTurn(
  supabase: SupabaseClient,
  roomId: string,
  content: string | null,
): Promise<BeginTurnResult> {
  const { data, error } = await supabase.rpc("begin_turn", {
    p_room_id: roomId,
    p_content: content,
  });
  if (error || !data) {
    throw new Error(`메시지를 저장하지 못했습니다: ${error?.message ?? "응답 없음"}`);
  }
  const v = data as { userMessageId: string | null; userSeq: number | null; replySeq: number };
  return {
    userMessageId: v.userMessageId,
    userSeq: v.userSeq === null ? null : Number(v.userSeq),
    replySeq: Number(v.replySeq),
  };
}

/**
 * 답장 저장. 예약한 seq와 미리 정한 id로 넣는다(스트림 첫 이벤트로 이미 알려 줬다).
 * 재생성(variant > 0)이면 선택 안 된 채로 넣고 `select_variant`로 선택을 옮긴다(M1-7).
 * 활성 경로에서 seq당 선택은 하나(부분 유니크 인덱스)라 바로 선택된 채로 넣을 수 없다.
 */
export async function saveReply(
  supabase: SupabaseClient,
  reply: {
    id: string;
    roomId: string;
    seq: number;
    variant?: number;
    characterId: string;
    content: string;
    presentCharacterIds: string[];
    /** 이 답에 준 목표 길이(M1-16) */
    targetChars?: number;
    /** 이 답에 준 탐색 축 값(M1-17). 선호를 끄면 null */
    style?: Record<string, unknown> | null;
    /** 상태창(M2-19). 답 글에서 뗀 것 */
    state?: ReplyState | null;
  },
): Promise<void> {
  const variant = reply.variant ?? 0;
  const { error } = await supabase.from("messages").insert({
    id: reply.id,
    room_id: reply.roomId,
    seq: reply.seq,
    variant,
    is_selected: variant === 0,
    role: "character",
    character_id: reply.characterId,
    content: reply.content,
    present_character_ids: reply.presentCharacterIds,
    target_chars: reply.targetChars ?? null,
    style: reply.style ?? null,
    reply_state: reply.state ?? null,
  });
  if (error) throw new Error(`답장을 저장하지 못했습니다: ${error.message}`);
  if (variant > 0) await selectVariant(supabase, reply.roomId, reply.seq, variant);
}

export type RegenerateTarget = { seq: number; variant: number; characterId: string | null };

/** 재생성 실패 이유(DB 함수의 오류 코드 → 화면 문구) */
export class TurnRuleError extends Error {
  constructor(
    readonly code: "not_found" | "not_regenerable" | "variant_limit",
    message: string,
  ) {
    super(message);
  }
}

function ruleError(error: { code?: string; message: string }): Error {
  switch (error.code) {
    case "P0002":
      return new TurnRuleError("not_found", "채팅방이나 답을 찾을 수 없어요.");
    case "22023":
      return new TurnRuleError(
        "not_regenerable",
        "마지막 캐릭터 답만 다시 만들거나 고를 수 있어요.",
      );
    case "54000":
      return new TurnRuleError("variant_limit", "답은 10개까지 만들 수 있어요.");
    default:
      return new Error(error.message);
  }
}

/** DB 함수 begin_regenerate: 마지막 캐릭터 답인지·10개 한도를 확인하고 다음 variant를 돌려준다(M1-7) */
export async function beginRegenerate(
  supabase: SupabaseClient,
  roomId: string,
): Promise<RegenerateTarget> {
  const { data, error } = await supabase.rpc("begin_regenerate", { p_room_id: roomId });
  if (error) throw ruleError(error);
  const v = data as { seq: number | string; variant: number; characterId: string | null };
  return { seq: Number(v.seq), variant: Number(v.variant), characterId: v.characterId };
}

/** DB 함수 select_variant: 마지막 seq에서 고른 변형으로 선택을 옮긴다(M1-7) */
export async function selectVariant(
  supabase: SupabaseClient,
  roomId: string,
  seq: number,
  variant: number,
): Promise<void> {
  const { error } = await supabase.rpc("select_variant", {
    p_room_id: roomId,
    p_seq: seq,
    p_variant: variant,
  });
  if (error) throw ruleError(error);
}

export type EditedMessage = { id: string; content: string; editedAt: string | null };

/** 메시지 수정 실패 이유 (DB 함수 edit_message의 오류 코드 → 화면 문구, M1-8) */
export class EditRuleError extends Error {
  constructor(
    readonly code: "not_found" | "invalid" | "too_long",
    message: string,
  ) {
    super(message);
  }
}

export type DeletedMessage = {
  seq: number;
  /** 같은 seq에 남은 후보 중 대신 선택된 것. 없으면 null(그 seq가 대화에서 빠짐) */
  selected: { id: string; variant: number; content: string } | null;
};

/**
 * DB 함수 delete_message: 화면에 보이는 답(후보) 하나만 소프트 삭제한다(M1-8 검수).
 * 같은 seq에 후보가 남아 있으면 지운 것 바로 앞(없으면 뒤) 번호가 대신 선택된다.
 */
export async function deleteMessage(
  supabase: SupabaseClient,
  roomId: string,
  messageId: string,
): Promise<DeletedMessage> {
  const { data, error } = await supabase.rpc("delete_message", {
    p_room_id: roomId,
    p_message_id: messageId,
  });
  if (error) {
    if (error.code === "P0002") {
      throw new EditRuleError("not_found", "메시지를 찾을 수 없어요. 새로고침해 보세요.");
    }
    if (error.code === "22023") throw new EditRuleError("invalid", "이 메시지는 지울 수 없어요.");
    throw new Error(error.message);
  }
  const v = data as {
    seq: number | string;
    selected: { id: string; variant: number | string; content: string } | null;
  };
  return {
    seq: Number(v.seq),
    selected: v.selected
      ? { id: v.selected.id, variant: Number(v.selected.variant), content: v.selected.content }
      : null,
  };
}

/** DB 함수 rewind_room: 그 seq 뒤의 메시지(후보 포함)를 소프트 삭제하고 지운 수를 돌려준다(M1-9) */
export async function rewindRoom(
  supabase: SupabaseClient,
  roomId: string,
  seq: number,
): Promise<number> {
  const { data, error } = await supabase.rpc("rewind_room", { p_room_id: roomId, p_seq: seq });
  if (error) {
    if (error.code === "P0002") {
      throw new EditRuleError("not_found", "메시지를 찾을 수 없어요. 새로고침해 보세요.");
    }
    throw new Error(error.message);
  }
  return Number(data);
}

/** DB 함수 edit_message: 활성 메시지의 내용을 바꾸고 edited_at을 남긴다(같은 내용이면 그대로) */
export async function editMessage(
  supabase: SupabaseClient,
  roomId: string,
  messageId: string,
  content: string,
): Promise<EditedMessage> {
  const { data, error } = await supabase.rpc("edit_message", {
    p_room_id: roomId,
    p_message_id: messageId,
    p_content: content,
  });
  if (error) {
    switch (error.code) {
      case "P0002":
        throw new EditRuleError("not_found", "메시지를 찾을 수 없어요. 새로고침해 보세요.");
      case "22023":
        throw new EditRuleError("invalid", "내용을 입력하세요.");
      case "22001":
        throw new EditRuleError("too_long", "글자 수 한도를 넘었어요.");
      default:
        throw new Error(error.message);
    }
  }
  const v = data as { id: string; content: string; editedAt: string | null };
  return { id: v.id, content: v.content, editedAt: v.editedAt };
}

export type UserPreferences = {
  /** 선호 반영을 켰나("내 취향") */
  enabled: boolean;
  learned: LearnedPreferences;
};

/** 선호 계산에 쓰는 반응 기록 종류(지운 답·되감기는 화면에만) */
export const PREFERENCE_KINDS = ["pick", "edit", "ooc", "like"] as const;
/** 방마다 배우는 특성에 쓰는 기록 종류 */
export const ROOM_STYLE_KINDS = ["pick", "like"] as const;

/**
 * 사용자 선호(M1-16): 켜기/끄기와 최근 반응 기록으로 계산한 선호. 꺼져 있으면 기록을 읽지 않고 기본값.
 * RLS로 본인 기록만 보인다. 길이·형식은 모든 방의 기록, 방마다 배우는 축(M1-17 전개 속도·묘사/대사 비율)은
 * 이번 방(roomId)의 최근 고른 답으로 계산한다.
 */
export async function loadPreferences(
  supabase: SupabaseClient,
  userId: string,
  roomId?: string,
): Promise<UserPreferences> {
  const { data: profile, error } = await supabase
    .from("profiles")
    .select("learn_preferences")
    .eq("id", userId)
    .maybeSingle();
  if (error) throw new Error(`취향 설정을 읽지 못했습니다: ${error.message}`);
  const enabled = profile?.learn_preferences !== false;
  if (!enabled) return { enabled, learned: NO_PREFERENCES };
  const [events, roomEvents] = await Promise.all([
    listFeedbackEvents(supabase, userId, {
      kinds: [...PREFERENCE_KINDS],
      limit: PREFERENCE_WINDOW,
    }),
    roomId
      ? listFeedbackEvents(supabase, userId, {
          kinds: [...ROOM_STYLE_KINDS],
          limit: ROOM_STYLE_WINDOW,
          roomId,
        })
      : Promise.resolve([]),
  ]);
  return {
    enabled,
    learned: computePreferences(events, roomId ? { id: roomId, events: roomEvents } : undefined),
  };
}

export type FeedbackRow = FeedbackEvent & {
  id: string;
  roomId: string;
  seq: number | null;
};

/** 최근 반응 기록(오래된 순으로 돌려준다) */
export async function listFeedbackEvents(
  supabase: SupabaseClient,
  userId: string,
  opts: { kinds?: string[]; limit: number; roomId?: string },
): Promise<FeedbackRow[]> {
  let q = supabase
    .from("feedback_events")
    .select("id, room_id, seq, kind, role, before_text, after_text, detail, created_at")
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .order("seq", { ascending: false })
    .limit(opts.limit);
  if (opts.kinds) q = q.in("kind", opts.kinds);
  if (opts.roomId) q = q.eq("room_id", opts.roomId);
  const { data, error } = await q;
  if (error) throw new Error(`반응 기록을 읽지 못했습니다: ${error.message}`);
  return sortFeedback(
    (
      (data ?? []) as {
        id: string;
        room_id: string;
        seq: number | string | null;
        kind: FeedbackEvent["kind"];
        role: FeedbackEvent["role"];
        before_text: string | null;
        after_text: string | null;
        detail: Record<string, unknown> | null;
        created_at: string;
      }[]
    ).map((r) => ({
      id: r.id,
      roomId: r.room_id,
      seq: r.seq === null ? null : Number(r.seq),
      kind: r.kind,
      role: r.role,
      beforeText: r.before_text,
      afterText: r.after_text,
      detail: r.detail ?? {},
      createdAt: r.created_at,
    })),
  );
}

/** DB 함수 toggle_like(M1-18): 좋아요를 누르거나(없으면) 취소한다(있으면). 지금 상태를 돌려준다 */
export async function toggleLike(
  supabase: SupabaseClient,
  roomId: string,
  messageId: string,
): Promise<{ liked: boolean }> {
  const { data, error } = await supabase.rpc("toggle_like", {
    p_room_id: roomId,
    p_message_id: messageId,
  });
  if (error) {
    if (error.code === "P0002") {
      throw new EditRuleError("not_found", "답을 찾을 수 없어요. 새로고침해 보세요.");
    }
    if (error.code === "22023") {
      throw new EditRuleError("invalid", "캐릭터 답에만 좋아요를 누를 수 있어요.");
    }
    throw new Error(`좋아요를 저장하지 못했습니다: ${error.message}`);
  }
  return { liked: Boolean((data as { liked?: boolean } | null)?.liked) };
}

/**
 * 기억 검색 재료(M2-5): DB 함수 `room_memory_for_prompt`가 화자가 아는 활성 기억·관계·인물·줄거리를 한 번에 준다.
 * 못 읽으면 null — 기억 없이 답한다(채팅을 막지 않는다).
 */
export async function loadMemorySource(
  supabase: SupabaseClient,
  roomId: string,
  characterId: string,
): Promise<MemorySource | null> {
  const { data, error } = await supabase.rpc("room_memory_for_prompt", {
    p_room_id: roomId,
    p_character_id: characterId,
  });
  if (error) {
    console.error("[generate] 기억 읽기 실패", error.message);
    return null;
  }
  return data ? parseMemorySource(data) : null;
}
