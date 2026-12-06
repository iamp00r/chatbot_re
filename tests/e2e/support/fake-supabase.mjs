// E2E용 가짜 Supabase 서버 (Auth·REST의 일부만). 실제 Supabase 없이 로그인 이후 흐름을 검사한다.
// - GET  /auth/v1/user          : 토큰 서명이 "fake-signature"이면 그 토큰의 사용자로 인정
// - POST /auth/v1/logout        : 204
// - GET  /rest/v1/profiles      : ?id=eq.<uuid> 로 조회
// - POST /rest/v1/profiles      : 생성 (요청 토큰의 sub와 id가 같아야 함 — RLS 흉내)
// - GET/POST/PATCH/DELETE /rest/v1/characters : `col=eq.값` 필터, order, select(무시하고 전체 행). 본인 행만(RLS 흉내)
// - GET/POST/PATCH/DELETE /rest/v1/stories, /rest/v1/story_characters : 작품 소유자만 쓰기(RLS 흉내).
//   GET stories는 select에 story_characters가 있으면 등장 캐릭터를 끼워 준다(PostgREST 임베드 흉내)
// - GET/POST/PATCH/DELETE /rest/v1/personas : 본인 행만. 기본 1개 트리거 흉내(첫 페르소나 기본, 새 기본이면 옛 기본 내림,
//   기본을 지우면 가장 최근에 고친 것을 기본으로), 여러 칸 order(`is_default.desc,created_at.asc`)
// - POST   /rest/v1/rpc/start_room : 내 작품만. 방·참여자·인트로 메시지(줄마다 하나), 페르소나 비면 기본(함수 흉내)
// - GET    /rest/v1/rooms : 본인 방만. select의 stories(…)·personas(…)·room_participants(…characters(…)) 임베드 흉내
// - PATCH/DELETE /rest/v1/rooms : 본인 방만(M1-11). 제목 1~50자 또는 null. 모델(M1-15)은 허용 목록 2개 또는 null. 지우면 메시지도 지우고 로그는 남긴다(프롬프트만 비움)
// - POST   /rest/v1/rpc/list_my_rooms : 내 채팅방 목록, 최근 대화 순(함수 흉내, M1-11). 메시지가 생기면 last_message_at이 오른다
// - GET    /rest/v1/messages : 본인 방의 메시지만, order=seq(.desc), limit, `is.null`·`in.(…)` 필터
// - POST   /rest/v1/messages : 답장 저장(본인 방만, seq·variant 중복 거부)
// - POST   /rest/v1/rpc/begin_turn : 사용자 메시지 저장 + 답장 seq 예약(함수 흉내)
// - POST   /rest/v1/rpc/begin_regenerate · select_variant : 재생성 예약·후보 고르기(함수 흉내, M1-7)
// - POST   /rest/v1/rpc/edit_message · delete_message : 메시지 수정·삭제(함수 흉내, M1-8)
// - POST   /rest/v1/rpc/rewind_room : 되감기(함수 흉내, M1-9)
// - POST   /rest/v1/rpc/toggle_like : 답 좋아요 누르기·취소(함수 흉내, M1-18)
// - GET    /rest/v1/room_participants : 본인 방의 참여자(장면 참여 in_scene·수다 정도, M3)
// - POST   /rest/v1/rpc/set_in_scene : 장면 참여자 넣고 빼기, 마지막 한 명은 못 뺌(함수 흉내, M3-4)
// - 다인캐(M3-1): 인트로 {{char2}}~{{char4}}는 그 순서의 캐릭터, rooms.auto_continue 0~3
// - 기억(M2 묶음 A~C1)은 fake-memory.mjs: room_memory_view · room_memory_for_prompt · memory_items ·
//   save_memory_item · set_memory_item_state · fork_room · GET memory_ops·memory_jobs ·
//   canon_nodes·canon_edges·canon_memories · /__e2e/memory_fixture·memory_extract(E2E 전용)
// - GET·DELETE /rest/v1/feedback_events : 본인 반응 기록(M1-16). 기록은 begin_turn·edit_message·delete_message·rewind_room 흉내가 남긴다
// - PATCH  /rest/v1/profiles      : 본인 행의 learn_preferences(M1-16 "내 취향" 켜기/끄기)
// - GET    /rest/v1/generation_logs : 본인 로그(owner_id)·본인 방 로그만, `eq`·`gte` 필터, order=created_at.desc, limit
// - POST   /rest/v1/rpc/set_node_layout : 그래프에서 끌어 옮긴 위치(M2-9, 잠그지 않음)
// - POST   /rest/v1/rpc/set_room_summary · unlock_room_summary : 줄거리 고치기(잠금)·잠금 풀기(M2-4)
// - POST   /__e2e/generation_logs : E2E 전용. 가짜 모델 호출의 로그(src/lib/llm/fake-log.ts). 실제 DB에서는 서버 Drizzle이 쓴다
// - POST   /rest/v1/rpc/shared_story : 내 작품·링크 공유 작품·기본 작품만(함수 흉내)
// - 기본(공식) 작품·캐릭터(owner_id null, M2.5-1)는 처음부터 들어 있다. 누구나 읽고 대화를 시작, 아무도 못 고침
// - /rest/v1/model_comparisons · comparison_turns · comparison_replies : 모델 비교(M1-13). 내 것만,
//   공개(revealed_at) 뒤에는 점수·턴을 막는다(RLS 흉내). GET·POST·PATCH·DELETE, eq·in·is.null 필터
// - POST   /storage/v1/object/avatars/<경로> : 업로드(첫 폴더가 본인 id여야 함 — 저장소 정책 흉내)
// - DELETE /storage/v1/object/avatars        : {prefixes:[…]} 삭제
// - GET    /storage/v1/object/public/avatars/<경로> : 올린 파일이 있으면 1×1 PNG
// 상태는 메모리에만 있다. 테스트마다 다른 사용자 id를 써서 서로 섞이지 않게 한다.
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";

import { createFakeMemory } from "./fake-memory.mjs";
// 기본(공식) 작품 원본(M2.5-1). Node 22.18+는 타입만 있는 TS를 바로 읽는다(타입 제거)
import { OFFICIAL_CHARACTERS, OFFICIAL_STORIES } from "../../../src/lib/official/content.ts";

const PORT = Number(process.env.FAKE_SUPABASE_PORT ?? 54399);
export const FAKE_SIGNATURE = "fake-signature";

/** @type {Map<string, {id: string, nickname: string, avatar_url: string | null}>} */
const profiles = new Map();

/** @type {Map<string, Record<string, unknown>>} */
const characters = new Map();
/** @type {Map<string, Record<string, unknown>>} */
const stories = new Map();
/** @type {{story_id: string, character_id: string, position: number}[]} */
let storyCharacters = [];
/** @type {Map<string, Record<string, unknown>>} */
const personas = new Map();
/** @type {Map<string, Record<string, unknown>>} */
const rooms = new Map();
/** rooms.chat_model 허용 값(M1-15, src/lib/chat/models.ts·DB check 제약과 같다) */
const CHAT_MODEL_IDS = ["google:gemini-3.5-flash", "anthropic:claude-sonnet-5-5"];
/** @type {Record<string, unknown>[]} */
let roomMessages = [];
/** @type {Record<string, unknown>[]} */
let feedbackEvents = [];
let feedbackClock = 0;
/** 반응 기록 하나 넣기(M1-16 DB 함수들의 기록 흉내) */
function recordFeedback(ownerId, row) {
  feedbackClock = Math.max(feedbackClock + 1, Date.now());
  feedbackEvents.push({
    id: randomUUID(),
    owner_id: ownerId,
    message_id: null,
    seq: null,
    role: null,
    before_text: null,
    after_text: null,
    detail: {},
    created_at: new Date(feedbackClock).toISOString(),
    ...row,
  });
}

let roomClock = 0;
/** 메시지가 생기면 방의 최근 대화 시각을 올린다(DB 트리거 messages_touch_room 흉내). 같은 밀리초여도 순서가 갈리게 */
function touchRoom(roomId) {
  const room = rooms.get(roomId);
  if (!room) return;
  roomClock = Math.max(roomClock + 1, Date.now());
  room.last_message_at = new Date(roomClock).toISOString();
}
function pushMessage(row) {
  roomMessages.push(row);
  touchRoom(row.room_id);
}
/** @type {Set<string>} */
const avatarObjects = new Set();
/** @type {Record<string, unknown>[]} */
const generationLogs = [];
/** @type {Map<string, Record<string, unknown>>} */
const comparisons = new Map();
/** @type {Record<string, unknown>[]} */
let comparisonTurns = [];
/** @type {Record<string, unknown>[]} */
let comparisonReplies = [];

// 기본(공식) 작품·캐릭터: 마이그레이션 20261205000001_multi_character.sql과 같은 내용(홈에는 listed만 public)
for (const c of OFFICIAL_CHARACTERS) {
  characters.set(c.id, {
    id: c.id,
    owner_id: null,
    name: c.name,
    tagline: c.tagline,
    avatar_url: null,
    appearance: c.appearance,
    personality: c.personality,
    speech_style: c.speechStyle,
    background: c.background,
    rules: c.rules,
    example_dialogues: c.exampleDialogues,
    visibility: "public",
    review_status: "approved",
    created_at: "2026-12-04T00:00:00.000Z",
    updated_at: "2026-12-04T00:00:00.000Z",
  });
}
for (const st of OFFICIAL_STORIES) {
  stories.set(st.id, {
    id: st.id,
    owner_id: null,
    title: st.title,
    description: st.description,
    world_setting: st.worldSetting,
    scenario: st.scenario,
    intro: st.intro,
    tags: st.tags,
    visibility: st.listed ? "public" : "unlisted",
    review_status: "approved",
    created_at: "2026-12-04T00:00:00.000Z",
    updated_at: "2026-12-04T00:00:00.000Z",
  });
  st.cast.forEach((c, i) =>
    storyCharacters.push({
      story_id: st.id,
      character_id: c.characterId,
      position: i,
      talkativeness: 0.5,
      relationship: c.relationship,
    }),
  );
}

const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/** PostgREST의 `col=eq.값` 필터만 흉내 낸다. */
function matchesFilters(row, params) {
  for (const [key, value] of params) {
    if (["select", "order", "limit", "offset", "columns"].includes(key)) continue;
    if (value.startsWith("eq.") && String(row[key]) !== value.slice(3)) return false;
    if (value.startsWith("neq.") && String(row[key]) === value.slice(4)) return false;
    if (value === "is.null" && row[key] != null) return false;
    if (value.startsWith("not.in.(")) {
      const list = value
        .slice(8, -1)
        .split(",")
        .map((v) => v.replace(/^"|"$/g, ""));
      if (list.includes(String(row[key]))) return false;
    }
    if (value.startsWith("in.(")) {
      const list = value
        .slice(4, -1)
        .split(",")
        .map((v) => v.replace(/^"|"$/g, ""));
      if (!list.includes(String(row[key]))) return false;
    }
    if (value.startsWith("gte.") && String(row[key]) < value.slice(4)) return false;
  }
  return true;
}

function wantsObject(req) {
  return req.headers.accept?.includes("vnd.pgrst.object");
}

function sendRows(req, res, rows, status = 200) {
  if (wantsObject(req)) {
    if (rows.length !== 1) {
      return send(res, 406, { code: "PGRST116", message: "no rows", details: null, hint: null });
    }
    return send(res, status, rows[0]);
  }
  return send(res, status, rows);
}

async function readRaw(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  return Buffer.concat(chunks);
}

async function handleCharacters(req, res, url, claims) {
  const own = () =>
    [...characters.values()].filter(
      (c) => c.owner_id === claims.sub && matchesFilters(c, url.searchParams),
    );
  // 읽기는 내 것 + 기본(공식, owner_id null)
  const readable = () =>
    [...characters.values()].filter(
      (c) =>
        (c.owner_id === claims.sub || c.owner_id === null) && matchesFilters(c, url.searchParams),
    );
  const returnRows = req.headers.prefer?.includes("return=representation");

  if (req.method === "GET") {
    const rows = readable();
    const order = url.searchParams.get("order");
    if (order) {
      const [col, dir] = order.split(".");
      rows.sort((a, b) => String(a[col]).localeCompare(String(b[col])) * (dir === "desc" ? -1 : 1));
    }
    return sendRows(req, res, rows);
  }

  if (req.method === "POST") {
    const body = await readBody(req);
    const row = Array.isArray(body) ? body[0] : body;
    if (!row || row.owner_id !== claims.sub) {
      return send(res, 403, {
        code: "42501",
        message: "new row violates row-level security policy",
      });
    }
    if (typeof row.example_dialogues === "string" && [...row.example_dialogues].length > 2000) {
      return send(res, 400, { code: "23514", message: "violates check constraint" });
    }
    const now = new Date().toISOString();
    const saved = { id: randomUUID(), created_at: now, updated_at: now, ...row };
    characters.set(saved.id, saved);
    return returnRows ? sendRows(req, res, [saved], 201) : send(res, 201);
  }

  if (req.method === "PATCH") {
    const body = await readBody(req);
    if (body?.owner_id && body.owner_id !== claims.sub) {
      return send(res, 403, {
        code: "42501",
        message: "new row violates row-level security policy",
      });
    }
    const rows = own();
    for (const row of rows) Object.assign(row, body, { updated_at: new Date().toISOString() });
    return returnRows ? sendRows(req, res, rows) : send(res, 204);
  }

  if (req.method === "DELETE") {
    const rows = own();
    for (const row of rows) characters.delete(row.id);
    return returnRows ? sendRows(req, res, rows) : send(res, 204);
  }
}

const RLS_DENIED = { code: "42501", message: "new row violates row-level security policy" };

function embedStoryCharacters(story, select) {
  if (!select?.includes("story_characters")) return story;
  const links = storyCharacters
    .filter((l) => l.story_id === story.id)
    .map((l) => {
      const c = characters.get(l.character_id);
      return {
        ...l,
        characters: c ? { id: c.id, name: c.name, avatar_url: c.avatar_url ?? null } : null,
      };
    });
  return { ...story, story_characters: links };
}

function sortRows(rows, order) {
  if (!order) return rows;
  const [col, dir] = order.split(".");
  return rows.sort(
    (a, b) => String(a[col]).localeCompare(String(b[col])) * (dir === "desc" ? -1 : 1),
  );
}

/** 글자 수 DB 제약 흉내(제목 50, 인트로 1,500) */
function violatesStoryChecks(row) {
  const len = (v) => (typeof v === "string" ? [...v].length : 0);
  return len(row.title) > 50 || len(row.intro) > 1500 || (row.tags?.length ?? 0) > 5;
}

async function handleStories(req, res, url, claims) {
  const own = () =>
    [...stories.values()].filter(
      (s) => s.owner_id === claims.sub && matchesFilters(s, url.searchParams),
    );
  // 읽기는 내 것 + 기본(공식, owner_id null)
  const readable = () =>
    [...stories.values()].filter(
      (s) =>
        (s.owner_id === claims.sub || s.owner_id === null) && matchesFilters(s, url.searchParams),
    );
  const returnRows = req.headers.prefer?.includes("return=representation");
  const select = url.searchParams.get("select");

  if (req.method === "GET") {
    const rows = sortRows(readable(), url.searchParams.get("order"));
    return sendRows(
      req,
      res,
      rows.map((r) => embedStoryCharacters(r, select)),
    );
  }
  if (req.method === "POST") {
    const body = await readBody(req);
    const row = Array.isArray(body) ? body[0] : body;
    if (!row || row.owner_id !== claims.sub) return send(res, 403, RLS_DENIED);
    if (violatesStoryChecks(row)) {
      return send(res, 400, { code: "23514", message: "violates check constraint" });
    }
    const now = new Date().toISOString();
    const saved = { id: randomUUID(), created_at: now, updated_at: now, ...row };
    stories.set(saved.id, saved);
    return returnRows ? sendRows(req, res, [saved], 201) : send(res, 201);
  }
  if (req.method === "PATCH") {
    const body = await readBody(req);
    if (body?.owner_id && body.owner_id !== claims.sub) return send(res, 403, RLS_DENIED);
    if (violatesStoryChecks(body ?? {})) {
      return send(res, 400, { code: "23514", message: "violates check constraint" });
    }
    const rows = own();
    for (const row of rows) Object.assign(row, body, { updated_at: new Date().toISOString() });
    return returnRows ? sendRows(req, res, rows) : send(res, 204);
  }
  if (req.method === "DELETE") {
    const rows = own();
    for (const row of rows) {
      stories.delete(row.id);
      storyCharacters = storyCharacters.filter((l) => l.story_id !== row.id); // cascade
    }
    return returnRows ? sendRows(req, res, rows) : send(res, 204);
  }
}

/** 여러 칸 order("a.desc,b.asc") */
function sortRowsMulti(rows, order) {
  if (!order) return rows;
  const keys = order.split(",").map((part) => part.split("."));
  return rows.sort((a, b) => {
    for (const [col, dir] of keys) {
      const c = String(a[col]).localeCompare(String(b[col])) * (dir === "desc" ? -1 : 1);
      if (c !== 0) return c;
    }
    return 0;
  });
}

let personaClock = 0;
/** 같은 밀리초에 여러 번 써도 순서가 갈리게 */
function personaNow() {
  personaClock = Math.max(personaClock + 1, Date.now());
  return new Date(personaClock).toISOString();
}

async function handlePersonas(req, res, url, claims) {
  const mine = () => [...personas.values()].filter((p) => p.owner_id === claims.sub);
  const own = () => mine().filter((p) => matchesFilters(p, url.searchParams));
  const returnRows = req.headers.prefer?.includes("return=representation");
  const tooLong = (row) =>
    (typeof row.name === "string" && ([...row.name].length > 30 || row.name.length === 0)) ||
    (typeof row.description === "string" && [...row.description].length > 1000);
  const demoteOthers = (id) => {
    for (const p of mine()) if (p.id !== id) p.is_default = false;
  };

  if (req.method === "GET") {
    return sendRows(req, res, sortRowsMulti(own(), url.searchParams.get("order")));
  }
  if (req.method === "POST") {
    const body = await readBody(req);
    const row = Array.isArray(body) ? body[0] : body;
    if (!row || row.owner_id !== claims.sub) return send(res, 403, RLS_DENIED);
    if (tooLong(row))
      return send(res, 400, { code: "23514", message: "violates check constraint" });
    const now = personaNow();
    const isDefault = row.is_default === true || mine().length === 0;
    const saved = {
      id: randomUUID(),
      created_at: now,
      updated_at: now,
      avatar_url: null,
      ...row,
      is_default: isDefault,
    };
    if (isDefault) demoteOthers(saved.id);
    personas.set(saved.id, saved);
    return returnRows ? sendRows(req, res, [saved], 201) : send(res, 201);
  }
  if (req.method === "PATCH") {
    const body = await readBody(req);
    if (body?.owner_id && body.owner_id !== claims.sub) return send(res, 403, RLS_DENIED);
    if (tooLong(body ?? {})) {
      return send(res, 400, { code: "23514", message: "violates check constraint" });
    }
    const rows = own();
    for (const row of rows) {
      if (body?.is_default === true && !row.is_default) demoteOthers(row.id);
      Object.assign(row, body, { updated_at: personaNow() });
    }
    return returnRows ? sendRows(req, res, rows) : send(res, 204);
  }
  if (req.method === "DELETE") {
    const rows = own();
    for (const row of rows) {
      personas.delete(row.id);
      if (row.is_default && !mine().some((p) => p.is_default)) {
        const next = sortRowsMulti(mine(), "updated_at.desc")[0];
        if (next) next.is_default = true;
      }
    }
    return returnRows ? sendRows(req, res, rows) : send(res, 204);
  }
}

/** src/lib/characters/example-dialogue.ts의 parseExampleDialogue와 같은 규칙 */
function parseIntro(raw) {
  const lines = [];
  for (const row of String(raw ?? "")
    .replace(/\r\n?/g, "\n")
    .split("\n")) {
    const m = /^\{\{(user|char([2-4])?|narrator)\}\}:[ \t]?/.exec(row);
    // char: 등장 순서(0부터, M3-1)
    if (m)
      lines.push({
        role: m[2] ? "char" : m[1],
        char: m[2] ? Number(m[2]) - 1 : 0,
        text: row.slice(m[0].length),
      });
    else if (lines.length > 0) lines[lines.length - 1].text += `\n${row}`;
    else if (row.trim() !== "") lines.push({ role: "char", text: row });
  }
  return lines.map((l) => ({ ...l, text: l.text.trim() })).filter((l) => l.text !== "");
}

async function handleStartRoom(req, res, claims) {
  const body = await readBody(req);
  const story = stories.get(body?.p_story_id);
  if (!story || (story.owner_id !== claims.sub && story.owner_id !== null)) {
    return send(res, 400, { code: "P0002", message: "작품을 찾을 수 없습니다" });
  }
  let personaId = body?.p_persona_id ?? null;
  if (personaId) {
    if (personas.get(personaId)?.owner_id !== claims.sub) return send(res, 403, RLS_DENIED);
  } else {
    personaId =
      [...personas.values()].find((p) => p.owner_id === claims.sub && p.is_default)?.id ?? null;
  }
  const links = storyCharacters
    .filter((l) => l.story_id === story.id)
    .sort((a, b) => a.position - b.position);
  const chars = links.map((l) => l.character_id);
  const id = randomUUID();
  const intro = parseIntro(story.intro);
  rooms.set(id, {
    id,
    owner_id: claims.sub,
    story_id: story.id,
    persona_id: personaId,
    title: story.title,
    chat_model: null,
    created_at: new Date().toISOString(),
    last_message_at: new Date().toISOString(),
    next_seq: intro.length + 1,
    intro_last_seq: intro.length,
    auto_continue: 0,
    participants: chars,
    // 장면 참여·수다 정도(room_participants 흉내, M3)
    scene: new Map(
      links.map((l) => [l.character_id, { in_scene: true, talkativeness: l.talkativeness ?? 0.5 }]),
    ),
  });
  intro.forEach((l, i) => {
    pushMessage({
      id: randomUUID(),
      room_id: id,
      seq: i + 1,
      variant: 0,
      is_selected: true,
      deleted_at: null,
      role: l.role === "char" ? "character" : l.role,
      character_id: l.role === "char" ? (chars[l.char] ?? chars[0] ?? null) : null,
      content: l.text,
      present_character_ids: [...chars].sort(),
    });
  });
  return send(res, 200, id);
}

async function handleRooms(req, res, url, claims) {
  const returnRows = req.headers.prefer?.includes("return=representation");
  const mine = () =>
    [...rooms.values()].filter(
      (r) => r.owner_id === claims.sub && matchesFilters(r, url.searchParams),
    );
  const pick = (r) => {
    const st = stories.get(r.story_id);
    return { id: r.id, title: r.title, stories: st ? { title: st.title } : null };
  };
  if (req.method === "PATCH") {
    // 이름 바꾸기(M1-11, rooms_title_len 흉내)·모델 바꾸기(M1-15, rooms_chat_model_allowed 흉내)
    const body = (await readBody(req)) ?? {};
    const badTitle =
      "title" in body &&
      body.title !== null &&
      (typeof body.title !== "string" || [...body.title].length < 1 || [...body.title].length > 50);
    const badModel =
      "chat_model" in body && body.chat_model !== null && !CHAT_MODEL_IDS.includes(body.chat_model);
    const badContinue =
      "auto_continue" in body &&
      !(Number.isInteger(body.auto_continue) && body.auto_continue >= 0 && body.auto_continue <= 3);
    if (badTitle || badModel || badContinue) {
      return send(res, 400, { code: "23514", message: "violates check constraint" });
    }
    const rows = mine();
    for (const r of rows) {
      if ("title" in body) r.title = body.title;
      if ("chat_model" in body) r.chat_model = body.chat_model;
      if ("auto_continue" in body) r.auto_continue = body.auto_continue;
    }
    return returnRows ? sendRows(req, res, rows.map(pick)) : send(res, 204);
  }
  if (req.method === "DELETE") {
    // 지우기(M1-11): 메시지는 함께 지우고, 로그는 남기되 프롬프트를 비운다(rooms_scrub_logs + FK set null 흉내)
    const rows = mine();
    for (const r of rows) {
      rooms.delete(r.id);
      roomMessages = roomMessages.filter((m) => m.room_id !== r.id);
      feedbackEvents = feedbackEvents.filter((e) => e.room_id !== r.id);
      for (const l of generationLogs) {
        if (l.room_id !== r.id) continue;
        l.prompt = { deleted: true };
        l.owner_id = l.owner_id ?? r.owner_id;
        l.room_id = null;
        l.message_id = null;
      }
    }
    return returnRows ? sendRows(req, res, rows.map(pick)) : send(res, 204);
  }
  if (req.method !== "GET") return;
  const select = url.searchParams.get("select") ?? "";
  const rows = [...rooms.values()]
    .filter((r) => r.owner_id === claims.sub && matchesFilters(r, url.searchParams))
    .map((r) => {
      const { participants, scene, ...row } = r;
      const out = { ...row };
      if (select.includes("stories(")) {
        const st = stories.get(r.story_id);
        out.stories = st
          ? {
              title: st.title,
              story_characters: storyCharacters
                .filter((l) => l.story_id === st.id)
                .map((l) => ({ character_id: l.character_id, position: l.position })),
            }
          : null;
      }
      if (select.includes("personas(")) {
        const p = r.persona_id ? personas.get(r.persona_id) : null;
        out.personas = p ? { name: p.name, avatar_url: p.avatar_url ?? null } : null;
      }
      if (select.includes("room_participants(")) {
        out.room_participants = participants.map((cid) => {
          const c = characters.get(cid);
          return {
            character_id: cid,
            in_scene: scene?.get(cid)?.in_scene ?? true,
            characters: c ? { id: c.id, name: c.name, avatar_url: c.avatar_url ?? null } : null,
          };
        });
      }
      return out;
    });
  return sendRows(req, res, sortRowsMulti(rows, url.searchParams.get("order")));
}

async function handleMessages(req, res, url, claims) {
  const ownsRoom = (id) => rooms.get(id)?.owner_id === claims.sub;
  if (req.method === "POST") {
    // 답장 저장(M1-5): 내 방에만, (room_id, seq, variant) 유일
    const body = await readBody(req);
    const row = Array.isArray(body) ? body[0] : body;
    if (!row || !ownsRoom(row.room_id)) return send(res, 403, RLS_DENIED);
    const variant = row.variant ?? 0;
    if (
      roomMessages.some(
        (m) => m.room_id === row.room_id && m.seq === row.seq && m.variant === variant,
      )
    ) {
      return send(res, 409, { code: "23505", message: "duplicate key" });
    }
    pushMessage({
      id: row.id ?? randomUUID(),
      variant,
      is_selected: true,
      deleted_at: null,
      character_id: null,
      present_character_ids: [],
      ...row,
    });
    return send(res, 201);
  }
  if (req.method !== "GET") return;
  const order = url.searchParams.get("order") ?? "";
  const desc = order === "seq.desc";
  let rows = roomMessages
    .filter((m) => ownsRoom(m.room_id) && matchesFilters(m, url.searchParams))
    .sort((a, b) =>
      order.startsWith("variant") ? a.variant - b.variant : desc ? b.seq - a.seq : a.seq - b.seq,
    );
  const limit = Number(url.searchParams.get("limit"));
  if (limit > 0) rows = rows.slice(0, limit);
  return sendRows(req, res, rows);
}

/** room_participants 읽기(M3): 본인 방만 */
function handleRoomParticipants(req, res, url, claims) {
  if (req.method !== "GET") return send(res, 405, { message: "not supported" });
  const rows = [...rooms.values()]
    .filter((r) => r.owner_id === claims.sub)
    .flatMap((r) =>
      r.participants.map((cid) => ({
        room_id: r.id,
        character_id: cid,
        in_scene: r.scene?.get(cid)?.in_scene ?? true,
        talkativeness: r.scene?.get(cid)?.talkativeness ?? 0.5,
      })),
    )
    .filter((row) => matchesFilters(row, url.searchParams));
  return sendRows(req, res, rows);
}

/** set_in_scene 함수 흉내(M3-4): 내 방, 방의 캐릭터, 마지막 한 명은 못 뺌 */
async function handleSetInScene(req, res, claims) {
  const body = await readBody(req);
  const room = rooms.get(body?.p_room_id);
  if (!room || room.owner_id !== claims.sub) {
    return send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });
  }
  const entry = room.scene?.get(body.p_character_id);
  if (!entry) return send(res, 400, { code: "P0002", message: "이 방의 캐릭터가 아닙니다" });
  const before = entry.in_scene;
  entry.in_scene = body.p_in_scene === true;
  const present = [...room.scene.entries()].filter(([, v]) => v.in_scene).map(([k]) => k);
  if (present.length === 0) {
    entry.in_scene = before;
    return send(res, 400, { code: "23514", message: "장면에는 캐릭터가 한 명 이상 있어야 합니다" });
  }
  return send(res, 200, present.sort());
}

/** list_my_rooms 함수 흉내(M1-11): 내 방, 최근 대화 순, 마지막 메시지 앞부분 */
async function handleListMyRooms(req, res, claims) {
  const body = await readBody(req);
  const limit = Math.min(Math.max(Number(body?.p_limit) || 100, 1), 200);
  const rows = [...rooms.values()]
    .filter((r) => r.owner_id === claims.sub)
    .sort((a, b) => String(b.last_message_at).localeCompare(String(a.last_message_at)))
    .slice(0, limit)
    .map((r) => {
      const story = stories.get(r.story_id);
      const persona = r.persona_id ? personas.get(r.persona_id) : null;
      const character = r.participants[0] ? characters.get(r.participants[0]) : null;
      const last = roomMessages
        .filter((m) => m.room_id === r.id && m.is_selected && m.deleted_at == null)
        .sort((a, b) => b.seq - a.seq)[0];
      return {
        id: r.id,
        title: r.title ?? null,
        story_id: r.story_id,
        story_title: story?.title ?? null,
        persona_name: persona?.name ?? null,
        character_name: character?.name ?? null,
        character_avatar_url: character?.avatar_url ?? null,
        last_message_at: r.last_message_at,
        last_role: last?.role ?? null,
        last_content: last ? [...String(last.content)].slice(0, 120).join("") : null,
      };
    });
  return send(res, 200, rows);
}

/** begin_turn 함수 흉내(M1-5): 사용자 메시지 저장 + 답장 seq 예약 */
async function handleBeginTurn(req, res, claims) {
  const body = await readBody(req);
  const room = rooms.get(body?.p_room_id);
  if (!room || room.owner_id !== claims.sub) {
    return send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });
  }
  const content = typeof body.p_content === "string" ? body.p_content.trim() : null;
  if (body.p_content != null && !content) {
    return send(res, 400, { code: "22023", message: "메시지가 비어 있습니다" });
  }
  // 고른 답(M1-16): 마지막이 모델이 만든 답이고 살아 있는 후보가 2개 이상이면
  const last = lastActive(room.id);
  if (last && last.role === "character" && last.seq > room.intro_last_seq) {
    const cands = roomMessages
      .filter((m) => m.room_id === room.id && m.seq === last.seq && !m.deleted_at)
      .sort((a, b) => a.variant - b.variant);
    if (cands.length >= 2) {
      feedbackEvents = feedbackEvents.filter(
        (e) => !(e.room_id === room.id && e.seq === last.seq && e.kind === "pick"),
      );
      const chars = (m) => [...String(m.content)].length;
      recordFeedback(claims.sub, {
        room_id: room.id,
        message_id: last.id,
        seq: last.seq,
        kind: "pick",
        role: "character",
        detail: {
          variant: last.variant,
          chars: chars(last),
          target: last.target_chars ?? null,
          style: last.style ?? null,
          candidates: cands.map((m) => ({
            variant: m.variant,
            chars: chars(m),
            target: m.target_chars ?? null,
            style: m.style ?? null,
          })),
        },
      });
    }
  }
  const start = room.next_seq;
  room.next_seq += content ? 2 : 1;
  let userMessageId = null;
  if (content) {
    userMessageId = randomUUID();
    pushMessage({
      id: userMessageId,
      room_id: room.id,
      seq: start,
      variant: 0,
      is_selected: true,
      deleted_at: null,
      role: "user",
      character_id: null,
      content,
    });
    const ooc = [...content.matchAll(/<([^<>]+)>/g)].map((m) => m[1].trim()).filter(Boolean);
    if (ooc.length > 0) {
      recordFeedback(claims.sub, {
        room_id: room.id,
        message_id: userMessageId,
        seq: start,
        kind: "ooc",
        role: "user",
        after_text: ooc.join("\n"),
      });
    }
  }
  return send(res, 200, {
    userMessageId,
    userSeq: content ? start : null,
    replySeq: room.next_seq - 1,
  });
}

/** edit_message 함수 흉내(M1-8): 활성 메시지만, 빈 글·글자 수, 같은 내용이면 그대로 */
/** toggle_like 흉내(M1-18): 모델이 만든 캐릭터 답(인트로 제외)에 좋아요를 누르거나 취소 */
/** memory_items 흉내: 넣은 순서대로 */
function handleMemoryItems(body, res, claims) {
  const room = mem.ownRoom(body, claims);
  if (!room) return send(res, 200, { memories: [], edges: [] });
  const m = mem.ensureMem(room);
  const nameOf = (id) => m.nodes.find((n) => n.id === id)?.name ?? "?";
  return send(res, 200, {
    memories: (body.p_memory_ids ?? [])
      .map((id) => m.memories.find((x) => x.id === id))
      .filter(Boolean),
    edges: (body.p_edge_ids ?? [])
      .map((id) => m.edges.find((e) => e.id === id))
      .filter(Boolean)
      .map((e) => ({ ...e, srcName: nameOf(e.src), dstName: nameOf(e.dst) })),
  });
}

/** set_room_summary · unlock_room_summary 흉내(M2-4) */
function handleSummaryEdit(pathname, body, res, claims) {
  const room = mem.ownRoom(body, claims);
  if (!room) return send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });
  if (pathname.endsWith("set_room_summary")) {
    const text = String(body.p_text ?? "").trim();
    if ([...text].length > 800)
      return send(res, 400, { code: "22001", message: "줄거리는 800자까지입니다" });
    room.summary = text;
    room.summary_locked = true;
  } else {
    room.summary_locked = false;
  }
  return send(res, 200, null);
}

async function handleToggleLike(req, res, claims) {
  const body = await readBody(req);
  const room = rooms.get(body?.p_room_id);
  if (!room || room.owner_id !== claims.sub) {
    return send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });
  }
  const msg = roomMessages.find(
    (m) => m.id === body.p_message_id && m.room_id === room.id && !m.deleted_at,
  );
  if (!msg) return send(res, 400, { code: "P0002", message: "메시지를 찾을 수 없습니다" });
  if (msg.role !== "character" || msg.seq <= room.intro_last_seq) {
    return send(res, 400, { code: "22023", message: "캐릭터 답에만 좋아요를 누를 수 있습니다" });
  }
  const before = feedbackEvents.length;
  feedbackEvents = feedbackEvents.filter((e) => !(e.message_id === msg.id && e.kind === "like"));
  if (feedbackEvents.length !== before) return send(res, 200, { liked: false });
  const chars = (m) => [...String(m.content)].length;
  const cands = roomMessages
    .filter((m) => m.room_id === room.id && m.seq === msg.seq && !m.deleted_at)
    .sort((a, b) => a.variant - b.variant);
  recordFeedback(claims.sub, {
    room_id: room.id,
    message_id: msg.id,
    seq: msg.seq,
    kind: "like",
    role: "character",
    detail: {
      variant: msg.variant,
      chars: chars(msg),
      target: msg.target_chars ?? null,
      style: msg.style ?? null,
      candidates: cands.map((m) => ({
        variant: m.variant,
        chars: chars(m),
        target: m.target_chars ?? null,
        style: m.style ?? null,
      })),
    },
  });
  return send(res, 200, { liked: true });
}

async function handleEditMessage(req, res, claims) {
  const body = await readBody(req);
  const room = rooms.get(body?.p_room_id);
  if (!room || room.owner_id !== claims.sub) {
    return send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });
  }
  const msg = roomMessages.find(
    (m) => m.id === body.p_message_id && m.room_id === room.id && m.is_selected && !m.deleted_at,
  );
  if (!msg) return send(res, 400, { code: "P0002", message: "메시지를 찾을 수 없습니다" });
  const content = String(body.p_content ?? "")
    .replace(/\r\n?/g, "\n")
    .trim();
  if (!content || msg.role === "system") {
    return send(res, 400, { code: "22023", message: "내용을 입력하세요" });
  }
  if ([...content].length > (msg.role === "user" ? 2000 : 4000)) {
    return send(res, 400, { code: "22001", message: "너무 깁니다" });
  }
  if (content !== msg.content) {
    recordFeedback(claims.sub, {
      room_id: room.id,
      message_id: msg.id,
      seq: msg.seq,
      kind: "edit",
      role: msg.role,
      before_text: msg.content,
      after_text: content,
      detail: { variant: msg.variant, target: msg.target_chars ?? null },
    });
    msg.content = content;
    msg.edited_at = new Date().toISOString();
  }
  return send(res, 200, { id: msg.id, content: msg.content, editedAt: msg.edited_at ?? null });
}

/** delete_message 함수 흉내(M1-8): 보이는 답 하나만 소프트 삭제, 남은 후보(앞 번호 우선)를 고른다 */
async function handleDeleteMessage(req, res, claims) {
  const body = await readBody(req);
  const room = rooms.get(body?.p_room_id);
  if (!room || room.owner_id !== claims.sub) {
    return send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });
  }
  const msg = roomMessages.find(
    (m) => m.id === body.p_message_id && m.room_id === room.id && m.is_selected && !m.deleted_at,
  );
  if (!msg) return send(res, 400, { code: "P0002", message: "메시지를 찾을 수 없습니다" });
  msg.deleted_at = new Date().toISOString();
  msg.is_selected = false;
  recordFeedback(claims.sub, {
    room_id: room.id,
    message_id: msg.id,
    seq: msg.seq,
    kind: "delete",
    role: msg.role,
    before_text: msg.content,
    detail: {
      variant: msg.variant,
      chars: [...String(msg.content)].length,
      target: msg.target_chars ?? null,
    },
  });
  const left = roomMessages
    .filter((m) => m.room_id === room.id && m.seq === msg.seq && !m.deleted_at)
    .sort(
      (a, b) =>
        Number(a.variant > msg.variant) - Number(b.variant > msg.variant) ||
        Math.abs(a.variant - msg.variant) - Math.abs(b.variant - msg.variant),
    );
  const next = left[0];
  if (next) next.is_selected = true;
  return send(res, 200, {
    seq: msg.seq,
    selected: next ? { id: next.id, variant: next.variant, content: next.content } : null,
  });
}

/** rewind_room 함수 흉내(M1-9): 그 seq 뒤의 메시지(후보 포함)를 소프트 삭제 */
async function handleRewind(req, res, claims) {
  const body = await readBody(req);
  const room = rooms.get(body?.p_room_id);
  if (!room || room.owner_id !== claims.sub) {
    return send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });
  }
  const seq = Number(body.p_seq);
  const active = roomMessages.some(
    (m) => m.room_id === room.id && m.seq === seq && m.is_selected && !m.deleted_at,
  );
  if (!active) return send(res, 400, { code: "P0002", message: "메시지를 찾을 수 없습니다" });
  const now = new Date().toISOString();
  let count = 0;
  for (const m of roomMessages) {
    if (m.room_id === room.id && m.seq > seq && !m.deleted_at) {
      m.deleted_at = now;
      count++;
    }
  }
  if (count > 0) {
    recordFeedback(claims.sub, {
      room_id: room.id,
      seq,
      kind: "rewind",
      detail: { removed: count },
    });
  }
  return send(res, 200, count);
}

/** 마지막 활성 메시지(선택된 것 중 seq가 가장 큰 것) */
function lastActive(roomId) {
  return roomMessages
    .filter((m) => m.room_id === roomId && m.is_selected && !m.deleted_at)
    .sort((a, b) => b.seq - a.seq)[0];
}

/** begin_regenerate·select_variant 함수 흉내(M1-7) */
async function handleVariants(req, res, url, claims) {
  const body = await readBody(req);
  const room = rooms.get(body?.p_room_id);
  if (!room || room.owner_id !== claims.sub) {
    return send(res, 400, { code: "P0002", message: "채팅방을 찾을 수 없습니다" });
  }
  const last = lastActive(room.id);
  const sameSeq = (seq) =>
    roomMessages.filter((m) => m.room_id === room.id && m.seq === seq && !m.deleted_at);

  if (url.pathname.endsWith("/begin_regenerate")) {
    if (!last || last.role !== "character" || last.seq <= room.intro_last_seq) {
      return send(res, 400, { code: "22023", message: "마지막 캐릭터 답만 다시 만들 수 있습니다" });
    }
    const all = sameSeq(last.seq);
    if (all.length >= 10) {
      return send(res, 400, { code: "54000", message: "답은 10개까지 만들 수 있습니다" });
    }
    // 번호는 지운 후보까지 보고 정한다(지운 행도 유니크 인덱스에 남아 있다)
    const everyVariant = roomMessages
      .filter((m) => m.room_id === room.id && m.seq === last.seq)
      .map((m) => m.variant);
    return send(res, 200, {
      seq: last.seq,
      variant: Math.max(...everyVariant) + 1,
      characterId: last.character_id,
    });
  }

  const seq = Number(body.p_seq);
  if (!last || last.seq !== seq || seq <= room.intro_last_seq) {
    return send(res, 400, { code: "22023", message: "마지막 캐릭터 답에서만 고를 수 있습니다" });
  }
  const all = sameSeq(seq);
  if (!all.some((m) => m.variant === body.p_variant && m.role === "character")) {
    return send(res, 400, { code: "P0002", message: "그 답을 찾을 수 없습니다" });
  }
  for (const m of all) m.is_selected = m.variant === body.p_variant;
  return send(res, 204);
}

async function handleStoryCharacters(req, res, url, claims) {
  const ownsStory = (id) => stories.get(id)?.owner_id === claims.sub;
  const readsStory = (id) => ownsStory(id) || stories.get(id)?.owner_id === null;
  const ownsCharacter = (id) => characters.get(id)?.owner_id === claims.sub;

  if (req.method === "POST") {
    const body = await readBody(req);
    const rows = Array.isArray(body) ? body : [body];
    const ignoreDup = req.headers.prefer?.includes("resolution=ignore-duplicates");
    for (const row of rows) {
      if (!ownsStory(row.story_id) || !ownsCharacter(row.character_id)) {
        return send(res, 403, RLS_DENIED);
      }
      const dup = storyCharacters.some(
        (l) => l.story_id === row.story_id && l.character_id === row.character_id,
      );
      const merge = req.headers.prefer?.includes("resolution=merge-duplicates");
      if (dup && !ignoreDup && !merge) {
        return send(res, 409, { code: "23505", message: "duplicate key" });
      }
      if (dup && merge) {
        const existing = storyCharacters.find(
          (l) => l.story_id === row.story_id && l.character_id === row.character_id,
        );
        Object.assign(existing, row);
      }
      if (!dup) storyCharacters.push({ position: 0, relationship: null, ...row });
    }
    return send(res, 201);
  }
  if (req.method === "DELETE") {
    storyCharacters = storyCharacters.filter(
      (l) => !(ownsStory(l.story_id) && matchesFilters(l, url.searchParams)),
    );
    return send(res, 204);
  }
  if (req.method === "GET") {
    return sendRows(
      req,
      res,
      storyCharacters.filter((l) => readsStory(l.story_id) && matchesFilters(l, url.searchParams)),
    );
  }
}

async function handleSharedStory(req, res, claims) {
  const body = await readBody(req);
  const s = stories.get(body?.p_story_id);
  if (!s || (s.owner_id !== claims.sub && s.owner_id !== null && s.visibility !== "unlisted")) {
    return send(res, 200, null);
  }
  const chars = storyCharacters
    .filter((l) => l.story_id === s.id)
    .map((l) => characters.get(l.character_id))
    .filter(Boolean)
    .map((c) => ({
      id: c.id,
      name: c.name,
      tagline: c.tagline ?? null,
      avatar_url: c.avatar_url ?? null,
    }));
  return send(res, 200, {
    id: s.id,
    title: s.title,
    description: s.description ?? null,
    intro: s.intro,
    tags: s.tags ?? [],
    visibility: s.visibility,
    is_owner: s.owner_id === claims.sub,
    is_official: s.owner_id === null,
    owner_nickname: s.owner_id === null ? null : (profiles.get(s.owner_id)?.nickname ?? ""),
    characters: chars,
  });
}

async function handleStorage(req, res, url, claims) {
  const publicPrefix = "/storage/v1/object/public/avatars/";
  if (req.method === "GET" && url.pathname.startsWith(publicPrefix)) {
    const path = decodeURIComponent(url.pathname.slice(publicPrefix.length));
    if (!avatarObjects.has(path)) return send(res, 404, { message: "Object not found" });
    res.writeHead(200, { "content-type": "image/png" });
    return res.end(PNG_1PX);
  }

  if (!claims) return send(res, 401, { statusCode: "403", error: "Unauthorized", message: "jwt" });

  const objectPrefix = "/storage/v1/object/avatars/";
  if (req.method === "POST" && url.pathname.startsWith(objectPrefix)) {
    const path = decodeURIComponent(url.pathname.slice(objectPrefix.length));
    await readRaw(req);
    if (path.split("/")[0] !== claims.sub || path.split("/").length !== 2) {
      return send(res, 400, {
        statusCode: "403",
        error: "Unauthorized",
        message: "new row violates row-level security policy",
      });
    }
    avatarObjects.add(path);
    return send(res, 200, { Key: `avatars/${path}`, Id: randomUUID() });
  }

  if (req.method === "DELETE" && url.pathname === "/storage/v1/object/avatars") {
    const body = await readBody(req);
    const removed = [];
    for (const p of body?.prefixes ?? []) {
      if (p.split("/")[0] === claims.sub && avatarObjects.delete(p)) removed.push({ name: p });
    }
    return send(res, 200, removed);
  }
}

function decodeToken(header) {
  const token = header?.startsWith("Bearer ") ? header.slice(7) : null;
  if (!token) return null;
  const [, payload, signature] = token.split(".");
  if (signature !== FAKE_SIGNATURE || !payload) return null;
  try {
    const claims = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    if (typeof claims.exp === "number" && claims.exp * 1000 < Date.now()) return null;
    return claims;
  } catch {
    return null;
  }
}

function send(res, status, body) {
  res.writeHead(status, { "content-type": "application/json" });
  res.end(body === undefined ? "" : JSON.stringify(body));
}

async function readBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : null;
}

/** 모델 비교 세 테이블(M1-13). RLS 흉내: 내 비교만, 공개 뒤에는 턴·답 추가와 점수 수정을 막는다 */
async function handleComparisons(req, res, url, claims) {
  const table = url.pathname.split("/").pop();
  const returnRows = req.headers.prefer?.includes("return=representation");
  const mine = (id) => comparisons.get(String(id))?.owner_id === claims.sub;
  const open = (id) => mine(id) && comparisons.get(String(id))?.revealed_at == null;
  const rls = () =>
    send(res, 403, { code: "42501", message: "new row violates row-level security policy" });
  const pickCols = (rows) => {
    const select = url.searchParams.get("select");
    if (!select || select === "*") return rows;
    const cols = select.split(",").map((c) => c.trim());
    return rows.map((r) => Object.fromEntries(cols.map((c) => [c, r[c] ?? null])));
  };

  if (table === "model_comparisons") {
    const rows = () =>
      [...comparisons.values()].filter(
        (c) => c.owner_id === claims.sub && matchesFilters(c, url.searchParams),
      );
    if (req.method === "POST") {
      const body = await readBody(req);
      const row = {
        id: randomUUID(),
        owner_id: claims.sub,
        scenario_id: body.scenario_id,
        models: body.models,
        revealed_at: null,
        created_at: new Date().toISOString(),
      };
      comparisons.set(row.id, row);
      return returnRows ? sendRows(req, res, pickCols([row]), 201) : send(res, 201);
    }
    if (req.method === "PATCH") {
      const body = await readBody(req);
      const hit = rows();
      for (const c of hit) c.revealed_at = body.revealed_at;
      return returnRows ? sendRows(req, res, pickCols(hit)) : send(res, 204);
    }
    if (req.method === "DELETE") {
      for (const c of rows()) {
        comparisons.delete(c.id);
        comparisonTurns = comparisonTurns.filter((t) => t.comparison_id !== c.id);
        comparisonReplies = comparisonReplies.filter((r) => r.comparison_id !== c.id);
      }
      return send(res, 204);
    }
    const sorted = rows().sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
    return sendRows(req, res, pickCols(sorted));
  }

  const store = table === "comparison_turns" ? comparisonTurns : comparisonReplies;
  const visible = () =>
    store.filter((r) => mine(r.comparison_id) && matchesFilters(r, url.searchParams));
  if (req.method === "POST") {
    const body = await readBody(req);
    const list = Array.isArray(body) ? body : [body];
    if (!list.every((r) => open(r.comparison_id))) return rls();
    for (const r of list) {
      if (table === "comparison_turns") {
        if (comparisonTurns.some((t) => t.comparison_id === r.comparison_id && t.turn === r.turn)) {
          return send(res, 409, { code: "23505", message: "duplicate key value" });
        }
        comparisonTurns.push({ ...r, created_at: new Date().toISOString() });
      } else {
        comparisonReplies.push({
          score_character: null,
          score_length: null,
          score_immersion: null,
          score_speed: null,
          note: null,
          ...r,
        });
      }
    }
    return send(res, 201);
  }
  if (req.method === "PATCH") {
    const body = await readBody(req);
    const hit = visible().filter((r) => open(r.comparison_id));
    for (const r of hit) Object.assign(r, body);
    return returnRows ? sendRows(req, res, pickCols(hit)) : send(res, 204);
  }
  if (req.method === "DELETE") {
    const hit = new Set(visible());
    if (table === "comparison_turns") {
      comparisonTurns = comparisonTurns.filter((t) => !hit.has(t));
      comparisonReplies = comparisonReplies.filter(
        (r) => ![...hit].some((t) => t.comparison_id === r.comparison_id && t.turn === r.turn),
      );
    }
    return send(res, 204);
  }
  const sorted = visible().sort(
    (a, b) =>
      Number(a.turn) - Number(b.turn) || String(a.label ?? "").localeCompare(String(b.label ?? "")),
  );
  return sendRows(req, res, pickCols(sorted));
}

const mem = createFakeMemory({
  rooms,
  stories,
  characters,
  personas,
  profiles,
  messages: () => roomMessages,
  pushMessage,
  send,
  sendRows,
  readBody,
});

const server = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", `http://${req.headers.host}`);
  const claims = decodeToken(req.headers.authorization);

  if (url.pathname === "/health") return send(res, 200, { ok: true });
  if (url.pathname === "/__e2e/generation_logs" && req.method === "POST") {
    // 게이트웨이의 GenerationLogEntry(camelCase) → generation_logs 행(snake_case)
    const e = await readBody(req);
    const id = randomUUID();
    generationLogs.push({
      id,
      owner_id: e.ownerId ?? null,
      room_id: e.roomId ?? null,
      message_id: e.messageId ?? null,
      purpose: e.purpose,
      model: e.model,
      prompt: e.prompt,
      input_tokens: e.inputTokens,
      output_tokens: e.outputTokens,
      cached_tokens: e.cachedTokens,
      ttft_ms: e.ttftMs,
      total_ms: e.totalMs,
      finish_reason: e.finishReason,
      error: e.error,
      injected_memory_ids: e.injectedMemoryIds ?? [],
      injected_edge_ids: e.injectedEdgeIds ?? [],
      injected_memory_cues: e.injectedMemoryCues ?? null,
      created_at: new Date().toISOString(),
    });
    return send(res, 201, { id });
  }
  if (url.pathname.startsWith("/__e2e/memory_") && req.method === "POST") {
    // E2E 전용(추출 LLM이 없다): fixture = 고정 기억, extract = 자동 추출 흉내, big = 노드 많은 그래프(M2-9), graph = 함께 나온 기억·관계 변화 이력(M2-9 보강)
    const body = await readBody(req);
    const room = rooms.get(body.room_id);
    if (!room) return send(res, 404, { message: "no room" });
    const kind = url.pathname.slice("/__e2e/memory_".length);
    if (kind === "fixture") {
      mem.fixture(room);
      return send(res, 201, { ok: true });
    }
    if (kind === "graph") {
      mem.graph(room);
      return send(res, 201, { ok: true });
    }
    if (kind === "extract") return send(res, 201, mem.extract(room));
    if (kind === "big") {
      mem.big(room, body.count ?? 200);
      return send(res, 201, { ok: true });
    }
  }

  if (url.pathname === "/auth/v1/user" && req.method === "GET") {
    if (!claims) return send(res, 401, { code: 401, error_code: "bad_jwt", msg: "invalid JWT" });
    return send(res, 200, {
      id: claims.sub,
      aud: "authenticated",
      role: "authenticated",
      email: claims.email,
      user_metadata: claims.user_metadata ?? {},
      app_metadata: {},
      created_at: new Date().toISOString(),
    });
  }

  if (url.pathname === "/auth/v1/logout") {
    res.writeHead(204);
    return res.end();
  }

  if (url.pathname === "/rest/v1/profiles") {
    if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT invalid" });

    if (req.method === "GET") {
      const id = url.searchParams.get("id")?.replace(/^eq\./, "");
      // RLS 흉내: 본인 행만 보인다
      const rows = [...profiles.values()].filter(
        (p) => p.id === claims.sub && (!id || p.id === id),
      );
      if (req.headers.accept?.includes("vnd.pgrst.object")) {
        if (rows.length !== 1) {
          return send(res, 406, {
            code: "PGRST116",
            message: "no rows",
            details: null,
            hint: null,
          });
        }
        return send(res, 200, rows[0]);
      }
      return send(res, 200, rows);
    }

    if (req.method === "POST") {
      const body = await readBody(req);
      const row = Array.isArray(body) ? body[0] : body;
      if (!row || row.id !== claims.sub) {
        return send(res, 403, {
          code: "42501",
          message: "new row violates row-level security policy",
        });
      }
      if (profiles.has(row.id)) {
        return send(res, 409, { code: "23505", message: "duplicate key value" });
      }
      profiles.set(row.id, {
        id: row.id,
        nickname: row.nickname,
        avatar_url: row.avatar_url ?? null,
        learn_preferences: true,
      });
      return send(res, 201);
    }

    if (req.method === "PATCH") {
      const body = await readBody(req);
      const profile = profiles.get(claims.sub);
      const id = url.searchParams.get("id")?.replace(/^eq\./, "");
      if (profile && id === claims.sub && typeof body?.learn_preferences === "boolean") {
        profile.learn_preferences = body.learn_preferences;
      }
      return send(res, 204);
    }
  }

  if (url.pathname === "/rest/v1/feedback_events") {
    if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT invalid" });
    // RLS 흉내: 본인 기록만
    const mine = (e) => e.owner_id === claims.sub && matchesFilters(e, url.searchParams);
    if (req.method === "GET") {
      let rows = feedbackEvents.filter(mine);
      rows.sort((a, b) => String(a.created_at).localeCompare(String(b.created_at)));
      if (url.searchParams.get("order")?.startsWith("created_at.desc")) rows = rows.reverse();
      const limit = Number(url.searchParams.get("limit"));
      if (limit > 0) rows = rows.slice(0, limit);
      return sendRows(req, res, rows);
    }
    if (req.method === "DELETE") {
      feedbackEvents = feedbackEvents.filter((e) => !mine(e));
      return send(res, 204);
    }
  }

  if (url.pathname === "/rest/v1/characters") {
    if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT invalid" });
    const handled = await handleCharacters(req, res, url, claims);
    if (handled !== undefined || res.writableEnded) return;
  }

  if (
    [
      "/rest/v1/rooms",
      "/rest/v1/messages",
      "/rest/v1/room_participants",
      "/rest/v1/rpc/set_in_scene",
      "/rest/v1/rpc/start_room",
      "/rest/v1/rpc/begin_turn",
      "/rest/v1/rpc/begin_regenerate",
      "/rest/v1/rpc/select_variant",
      "/rest/v1/rpc/edit_message",
      "/rest/v1/rpc/delete_message",
      "/rest/v1/rpc/rewind_room",
      "/rest/v1/rpc/toggle_like",
      "/rest/v1/rpc/list_my_rooms",
      "/rest/v1/rpc/room_memory_view",
      "/rest/v1/rpc/room_memory_for_prompt",
      "/rest/v1/rpc/memory_items",
      "/rest/v1/rpc/set_room_summary",
      "/rest/v1/rpc/unlock_room_summary",
      "/rest/v1/rpc/save_memory_item",
      "/rest/v1/rpc/set_memory_item_state",
      "/rest/v1/rpc/fork_room",
      "/rest/v1/rpc/set_node_layout",
      "/rest/v1/memory_ops",
      "/rest/v1/memory_jobs",
      "/rest/v1/generation_logs",
    ].includes(url.pathname)
  ) {
    if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT invalid" });
    if (url.pathname === "/rest/v1/rooms") await handleRooms(req, res, url, claims);
    else if (url.pathname === "/rest/v1/messages") await handleMessages(req, res, url, claims);
    else if (url.pathname === "/rest/v1/room_participants") {
      handleRoomParticipants(req, res, url, claims);
    } else if (url.pathname === "/rest/v1/rpc/set_in_scene" && req.method === "POST") {
      await handleSetInScene(req, res, claims);
    } else if (url.pathname === "/rest/v1/rpc/begin_turn" && req.method === "POST") {
      await handleBeginTurn(req, res, claims);
    } else if (url.pathname === "/rest/v1/rpc/edit_message" && req.method === "POST") {
      await handleEditMessage(req, res, claims);
    } else if (url.pathname === "/rest/v1/rpc/delete_message" && req.method === "POST") {
      await handleDeleteMessage(req, res, claims);
    } else if (url.pathname === "/rest/v1/rpc/rewind_room" && req.method === "POST") {
      await handleRewind(req, res, claims);
    } else if (url.pathname === "/rest/v1/rpc/toggle_like" && req.method === "POST") {
      await handleToggleLike(req, res, claims);
    } else if (url.pathname === "/rest/v1/rpc/room_memory_view" && req.method === "POST") {
      // 남의 방이면 null(RLS)
      const body = await readBody(req);
      const room = mem.ownRoom(body, claims);
      send(res, 200, room ? mem.view(room, body.p_since ?? null) : null);
    } else if (url.pathname === "/rest/v1/rpc/room_memory_for_prompt" && req.method === "POST") {
      const body = await readBody(req);
      const room = mem.ownRoom(body, claims);
      send(res, 200, room ? mem.forPrompt(room, body.p_character_id) : null);
    } else if (
      [
        "/rest/v1/rpc/save_memory_item",
        "/rest/v1/rpc/set_memory_item_state",
        "/rest/v1/rpc/fork_room",
        "/rest/v1/rpc/set_node_layout",
      ].includes(url.pathname) &&
      req.method === "POST"
    ) {
      const body = await readBody(req);
      const room = mem.ownRoom(body, claims);
      const fn = url.pathname.split("/").pop();
      if (!room) mem.notFound(res);
      else if (fn === "save_memory_item") mem.saveItem(room, body, res);
      else if (fn === "set_memory_item_state") mem.setState(room, body, res);
      else if (fn === "set_node_layout") mem.setLayout(room, body, res);
      else mem.fork(room, body, res);
    } else if (
      (url.pathname === "/rest/v1/memory_ops" || url.pathname === "/rest/v1/memory_jobs") &&
      req.method === "GET"
    ) {
      mem.readOps(url, claims, res, req);
    } else if (url.pathname === "/rest/v1/rpc/memory_items" && req.method === "POST") {
      handleMemoryItems(await readBody(req), res, claims);
    } else if (
      (url.pathname === "/rest/v1/rpc/set_room_summary" ||
        url.pathname === "/rest/v1/rpc/unlock_room_summary") &&
      req.method === "POST"
    ) {
      handleSummaryEdit(url.pathname, await readBody(req), res, claims);
    } else if (url.pathname === "/rest/v1/rpc/list_my_rooms" && req.method === "POST") {
      await handleListMyRooms(req, res, claims);
    } else if (url.pathname.startsWith("/rest/v1/rpc/") && !url.pathname.endsWith("start_room")) {
      await handleVariants(req, res, url, claims);
    } else if (url.pathname === "/rest/v1/generation_logs" && req.method === "GET") {
      // 본인 방 로그만(RLS 흉내). 가짜 모델 호출만 남는다(/__e2e/generation_logs)
      let rows = generationLogs
        .filter(
          (l) => l.owner_id === claims.sub || rooms.get(String(l.room_id))?.owner_id === claims.sub,
        )
        .filter((l) => matchesFilters(l, url.searchParams));
      if (url.searchParams.get("order")?.startsWith("created_at.desc")) rows = [...rows].reverse();
      const limit = Number(url.searchParams.get("limit"));
      if (limit > 0) rows = rows.slice(0, limit);
      sendRows(req, res, rows);
    } else if (req.method === "POST") await handleStartRoom(req, res, claims);
    if (res.writableEnded) return;
  }

  if (
    [
      "/rest/v1/model_comparisons",
      "/rest/v1/comparison_turns",
      "/rest/v1/comparison_replies",
    ].includes(url.pathname)
  ) {
    if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT invalid" });
    await handleComparisons(req, res, url, claims);
    if (res.writableEnded) return;
  }

  if (url.pathname === "/rest/v1/personas") {
    if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT invalid" });
    await handlePersonas(req, res, url, claims);
    if (res.writableEnded) return;
  }

  if (
    ["/rest/v1/stories", "/rest/v1/story_characters", "/rest/v1/rpc/shared_story"].includes(
      url.pathname,
    )
  ) {
    if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT invalid" });
    if (url.pathname === "/rest/v1/stories") await handleStories(req, res, url, claims);
    else if (url.pathname === "/rest/v1/story_characters") {
      await handleStoryCharacters(req, res, url, claims);
    } else if (req.method === "POST") await handleSharedStory(req, res, claims);
    if (res.writableEnded) return;
  }

  if (
    ["/rest/v1/canon_nodes", "/rest/v1/canon_edges", "/rest/v1/canon_memories"].includes(
      url.pathname,
    )
  ) {
    if (!claims) return send(res, 401, { code: "PGRST301", message: "JWT invalid" });
    await mem.handleCanon(req, res, url, claims);
    if (res.writableEnded) return;
  }

  if (url.pathname.startsWith("/storage/v1/")) {
    await handleStorage(req, res, url, claims);
    if (res.writableEnded) return;
  }

  // 테스트 확인용: 지금 올라가 있는 아바타 경로 목록
  if (url.pathname === "/__test/avatars") return send(res, 200, [...avatarObjects]);

  return send(res, 404, { message: `fake-supabase: ${req.method} ${url.pathname} 없음` });
});

server.listen(PORT, "127.0.0.1", () => {
  console.log(`[fake-supabase] http://127.0.0.1:${PORT}`);
});
