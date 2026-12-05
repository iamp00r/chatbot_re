import { randomUUID } from "node:crypto";

import { expect, type BrowserContext, type Page } from "@playwright/test";

import { serializeExampleDialogue } from "../../../src/lib/characters/example-dialogue";
import { toCharacterRow, validateCharacter } from "../../../src/lib/characters/fields";
import { toPersonaRow, validatePersona } from "../../../src/lib/personas/fields";
import { toStoryCharacterRows, toStoryRow, validateStory } from "../../../src/lib/stories/fields";
import { PNG_1PX } from "./images";
import { FAKE_SUPABASE_URL, signInAs } from "./session";

/**
 * 채팅 E2E의 빠른 준비: 온보딩 → 캐릭터 → 작품 → 대화 시작을 화면으로 거치지 않고,
 * 가짜 Supabase의 REST·RPC(앱과 같은 경로, RLS 흉내 그대로)에 바로 넣은 뒤 `/rooms/<id>`로 간다.
 *
 * 행 모양은 앱의 서버 액션과 같은 함수(validate* → to*Row)로 만든다 — 폼과 DB 사이 변환이 바뀌어도 어긋나지 않게.
 * 만드는 흐름 자체는 characters·stories·rooms·personas spec이 화면으로 검사한다.
 */

type Seed = {
  userId?: string;
  email?: string;
  nickname?: string;
  /** 사진 있는 기본 페르소나 "하윤"을 만든다(새 방이 이 페르소나로 시작) */
  personaWithPhoto?: boolean;
  character?: {
    name: string;
    exampleDialogues: { role: "user" | "char" | "narrator"; text: string }[];
  };
  /** 첫 캐릭터 뒤에 함께 등장할 캐릭터(다인캐, M3-1). 인트로 줄은 `char: 2`처럼 순서를 적는다 */
  extraCharacters?: { name: string; talkativeness?: number }[];
  story?: {
    title: string;
    intro: { role: "user" | "char" | "narrator"; text: string; char?: number }[];
  };
};

/** chat.spec 기본 데이터(예전 화면 준비와 같은 값) */
const DEFAULT_CHARACTER = {
  name: "리아",
  exampleDialogues: [
    { role: "user" as const, text: "메뉴 좀 보여 주세요." },
    { role: "char" as const, text: "오늘은 유자차가 좋아요." },
  ],
};
const DEFAULT_STORY = {
  title: "비 오는 찻집",
  intro: [
    { role: "narrator" as const, text: "문에 달린 종이 울린다." },
    { role: "char" as const, text: "어서 오세요." },
  ],
};

export async function seedRoom(
  page: Page,
  context: BrowserContext,
  baseURL: string,
  {
    userId = randomUUID(),
    email = "chat@example.com",
    nickname = "손님",
    personaWithPhoto = false,
    character = DEFAULT_CHARACTER,
    extraCharacters = [],
    story = DEFAULT_STORY,
  }: Seed = {},
) {
  const session = await signInAs(context, baseURL, { id: userId, email });
  const auth = { authorization: `Bearer ${session.access_token}`, apikey: "fake-anon-key" };

  const call = async (path: string, body: unknown, prefer?: string) => {
    const res = await fetch(`${FAKE_SUPABASE_URL}${path}`, {
      method: "POST",
      headers: {
        ...auth,
        "content-type": "application/json",
        ...(prefer ? { prefer } : {}),
      },
      body: JSON.stringify(body),
    });
    if (!res.ok) throw new Error(`seed ${path}: ${res.status} ${await res.text()}`);
    const text = await res.text();
    return text ? JSON.parse(text) : null;
  };
  const insert = async (table: string, row: Record<string, unknown>) => {
    const rows = await call(`/rest/v1/${table}`, row, "return=representation");
    return rows[0] as { id: string };
  };

  // 온보딩(src/app/auth/actions.ts)
  await call("/rest/v1/profiles", { id: userId, nickname, avatar_url: null });

  if (personaWithPhoto) {
    // src/lib/characters/avatar-storage.ts uploadAvatar와 같은 경로·공개 주소
    const path = `${userId}/${randomUUID()}.png`;
    const up = await fetch(`${FAKE_SUPABASE_URL}/storage/v1/object/avatars/${path}`, {
      method: "POST",
      headers: { ...auth, "content-type": "image/png" },
      body: PNG_1PX,
    });
    if (!up.ok) throw new Error(`seed avatar: ${up.status}`);
    const persona = validatePersona({ name: "하윤", description: "", isDefault: false });
    if (!persona.ok) throw new Error(JSON.stringify(persona.errors));
    await insert("personas", {
      ...toPersonaRow(persona.data),
      avatar_url: `${FAKE_SUPABASE_URL}/storage/v1/object/public/avatars/${path}`,
      owner_id: userId,
    });
  }

  const char = validateCharacter({
    name: character.name,
    tagline: "",
    appearance: "",
    personality: "",
    speechStyle: "",
    background: "",
    rules: "",
    exampleDialogues: serializeExampleDialogue(character.exampleDialogues),
  });
  if (!char.ok) throw new Error(JSON.stringify(char.errors));
  const { id: characterId } = await insert("characters", {
    ...toCharacterRow(char.data),
    owner_id: userId,
  });

  const extraIds: string[] = [];
  for (const extra of extraCharacters) {
    const c = validateCharacter({
      name: extra.name,
      tagline: "",
      appearance: "",
      personality: "",
      speechStyle: "",
      background: "",
      rules: "",
      exampleDialogues: `{{char}}: 나는 ${extra.name}.`,
    });
    if (!c.ok) throw new Error(JSON.stringify(c.errors));
    extraIds.push((await insert("characters", { ...toCharacterRow(c.data), owner_id: userId })).id);
  }

  const st = validateStory({
    title: story.title,
    description: "",
    worldSetting: "",
    scenario: "",
    intro: serializeExampleDialogue(story.intro),
    tags: "",
    cast: [characterId, ...extraIds].map((id) => ({ characterId: id, relationship: "" })),
    visibility: "private",
  });
  if (!st.ok) throw new Error(JSON.stringify(st.errors));
  const { id: storyId } = await insert("stories", { ...toStoryRow(st.data), owner_id: userId });
  const castRows = toStoryCharacterRows(storyId, st.data).map((row, i) =>
    i === 0 ? row : { ...row, talkativeness: extraCharacters[i - 1].talkativeness ?? 0.5 },
  );
  for (const row of castRows) await call("/rest/v1/story_characters", row);

  // 작품 상세의 "대화 시작"(src/app/rooms/actions.ts): 페르소나를 비우면 기본 페르소나
  const roomId = (await call("/rest/v1/rpc/start_room", {
    p_story_id: storyId,
    p_persona_id: null,
  })) as string;

  await page.goto(`/rooms/${roomId}`);
  await expect(page).toHaveURL(new RegExp(`/rooms/${roomId}$`));
  return { userId, characterId, extraIds, storyId, roomId };
}
