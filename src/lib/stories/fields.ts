import { z } from "zod";

import {
  charIndexOf,
  MAX_STORY_CHARACTERS,
  parseExampleDialogue,
  serializeExampleDialogue,
} from "@/lib/characters/example-dialogue";
import { countChars, josa, normalizeText } from "@/lib/characters/fields";

/**
 * 작품 입력칸 정의(F-CR-4, F-CR-6). 화면(글자 수 표시)과 서버(저장 전 검증)가 같은 정의를 쓴다.
 * 한도는 DB check(supabase/migrations/20261130000002_story_fields_sharing.sql)와 같다.
 *
 * M1-1 2차 검수 결정: 캐릭터는 여러 작품에 다시 쓰는 "인물"이고, 상황·관계·세계관은 작품에 둔다.
 * 예전 world_setting 한 칸을 세계관 / 시작 상황 / 나와 캐릭터의 관계(모두 선택)로 나눴다. 인트로는 필수.
 *
 * M1-2 검수 결정:
 * - 관계는 "나와 그 캐릭터" 사이라 등장 캐릭터마다 따로 적는다(DB `story_characters.relationship`).
 *   M3-1(다인캐)부터 등장 캐릭터는 1~4명이고 폼 값 `cast`가 캐릭터마다 { characterId, relationship }을 순서대로 담는다.
 *   인트로의 캐릭터 줄은 몇 번째 캐릭터인지 적는다(`{{char}}`·`{{char2}}`…, `example-dialogue.ts`).
 * - 인트로는 "말하는 쪽" 하나를 고르는 대신 예시 대화처럼 줄마다 [내레이션 / 나 / 캐릭터]를 골라 적는다.
 *   저장 형식도 예시 대화와 같다(`{{narrator}}: …` 줄 머리표, `src/lib/characters/example-dialogue.ts`).
 */

export const STORY_TEXT_FIELDS = {
  title: { label: "제목", max: 50, required: true, multiline: false },
  description: { label: "소개글", max: 500, required: false, multiline: true },
  worldSetting: { label: "세계관", max: 2000, required: false, multiline: true },
  scenario: { label: "시작 상황", max: 1000, required: false, multiline: true },
  relationship: { label: "나와 캐릭터의 관계", max: 1000, required: false, multiline: true },
  // 줄 머리표 포함 글자 수(예시 대화와 같은 기준). DB check와 같다
  intro: { label: "인트로", max: 2000, required: true, multiline: true },
} as const;

export type StoryTextKey = keyof typeof STORY_TEXT_FIELDS;
/** 작품 한 칸짜리 글(관계는 캐릭터마다라 `cast`에) */
export type StoryOwnTextKey = Exclude<StoryTextKey, "relationship">;
export const STORY_TEXT_KEYS = (Object.keys(STORY_TEXT_FIELDS) as StoryTextKey[]).filter(
  (k): k is StoryOwnTextKey => k !== "relationship",
);

export { MAX_STORY_CHARACTERS };

/** 등장 캐릭터 한 명(순서대로). 관계는 "나와 이 캐릭터" */
export type CastEntry = { characterId: string; relationship: string };

export const TAG_MAX_COUNT = 5;
export const TAG_MAX_CHARS = 15;

export const VISIBILITIES = ["private", "unlisted"] as const;
export type StoryVisibility = (typeof VISIBILITIES)[number];
export const VISIBILITY_LABELS: Record<StoryVisibility, string> = {
  private: "비공개",
  unlisted: "링크 공유",
};

/** 폼에서 오는 값. tags는 쉼표로 구분한 한 줄, cast는 등장 캐릭터 순서대로. */
export type StoryFormValues = Record<StoryOwnTextKey, string> & {
  tags: string;
  cast: CastEntry[];
  visibility: string;
};

/** 오류 키: 칸 이름, 등장 캐릭터 전체는 `cast`, 캐릭터별 관계는 `relationship.0`… */
export type StoryFieldKey = keyof StoryFormValues | `relationship.${number}`;
export type StoryFieldErrors = Partial<Record<StoryFieldKey, string>>;

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/; // 탭·줄바꿈 외 제어 문자

export function cleanStoryText(key: StoryTextKey, raw: string): string {
  if (key === "intro") return serializeExampleDialogue(parseExampleDialogue(raw));
  const t = normalizeText(raw).trim();
  return STORY_TEXT_FIELDS[key].multiline ? t : t.replace(/\s+/g, " ");
}

/** 태그: 쉼표(또는 #)로 나누고, 앞뒤 공백·맨 앞 #을 떼고, 빈 것과 중복(대소문자 무시)을 뺀다. */
export function parseTags(raw: string): string[] {
  const seen = new Set<string>();
  const tags: string[] = [];
  for (const part of normalizeText(raw).split(/[,\n#]/)) {
    const t = part.trim().replace(/\s+/g, " ");
    if (t === "") continue;
    const key = t.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    tags.push(t);
  }
  return tags;
}

export function storyRequiredMessage(key: StoryFieldKey | StoryTextKey): string {
  if (key.startsWith("relationship.")) return "관계를 입력하세요.";
  if (key === "cast") return "등장 캐릭터를 골라 주세요.";
  if (key === "intro") return "인트로에 내레이션이나 캐릭터 줄을 한 줄 이상 넣어 주세요.";
  if (key in STORY_TEXT_FIELDS) {
    return `${josa(STORY_TEXT_FIELDS[key as StoryTextKey].label, "을", "를")} 입력하세요.`;
  }
  return "입력하세요.";
}

/** 인트로에 내레이션이나 캐릭터 줄이 있는지. "나"의 줄만 있으면 AI가 이어 갈 장면이 없다. */
export function hasSceneLine(intro: string): boolean {
  return parseExampleDialogue(intro).some((l) => l.role !== "user" && l.text !== "");
}

function isFilled(key: StoryTextKey, cleaned: string): boolean {
  return key === "intro" ? hasSceneLine(cleaned) : cleaned.length > 0;
}

function textField(key: StoryTextKey) {
  const { label, max, required } = STORY_TEXT_FIELDS[key];
  return z
    .string()
    .transform((v) => cleanStoryText(key, v))
    .refine((v) => !required || isFilled(key, v), storyRequiredMessage(key))
    .refine(
      (v) => countChars(v) <= max,
      `${josa(label, "은", "는")} ${max.toLocaleString()}자 이하로 입력하세요.`,
    )
    .refine((v) => !CONTROL.test(v), `${label}에 쓸 수 없는 문자가 들어 있습니다.`);
}

/** 인트로 캐릭터 줄이 등장 캐릭터 수 안에 있는지(뺀 캐릭터의 줄이 남지 않게) */
export function introFitsCast(intro: string, castSize: number): boolean {
  return parseExampleDialogue(intro).every((l) => (charIndexOf(l) ?? 0) < castSize);
}

export const castSchema = z
  .array(
    z.object({
      characterId: z.uuid(storyRequiredMessage("cast")),
      relationship: textField("relationship"),
    }),
  )
  .min(1, storyRequiredMessage("cast"))
  .max(MAX_STORY_CHARACTERS, `등장 캐릭터는 ${MAX_STORY_CHARACTERS}명까지 고를 수 있어요.`)
  .refine(
    (c) => new Set(c.map((x) => x.characterId)).size === c.length,
    "같은 캐릭터를 두 번 고를 수 없어요.",
  );

export const storyInputSchema = z
  .object({
    title: textField("title"),
    description: textField("description"),
    worldSetting: textField("worldSetting"),
    scenario: textField("scenario"),
    intro: textField("intro"),
    tags: z
      .string()
      .transform(parseTags)
      .refine((t) => t.length <= TAG_MAX_COUNT, `태그는 ${TAG_MAX_COUNT}개까지 넣을 수 있어요.`)
      .refine(
        (t) => t.every((x) => countChars(x) <= TAG_MAX_CHARS),
        `태그 하나는 ${TAG_MAX_CHARS}자 이하로 입력하세요.`,
      )
      .refine((t) => t.every((x) => !CONTROL.test(x)), "태그에 쓸 수 없는 문자가 들어 있습니다."),
    cast: castSchema,
    visibility: z.enum(VISIBILITIES, "공개 범위를 골라 주세요."),
  })
  .refine((v) => introFitsCast(v.intro, v.cast.length), {
    path: ["intro"],
    message: "인트로에 등장 캐릭터에서 뺀 캐릭터의 줄이 있어요. 말하는 쪽을 다시 골라 주세요.",
  });

export type StoryInput = z.infer<typeof storyInputSchema>;

const FORM_KEYS = [...STORY_TEXT_KEYS, "tags", "visibility"] as const;

/** FormData → 폼 값. 등장 캐릭터는 `characterId`·`relationship`을 같은 순서로 여러 번 보낸다 */
export function readStoryForm(formData: FormData): StoryFormValues {
  const str = (v: FormDataEntryValue | null | undefined) => (typeof v === "string" ? v : "");
  const ids = formData.getAll("characterId").map(str);
  const rels = formData.getAll("relationship").map(str);
  return {
    ...(Object.fromEntries(FORM_KEYS.map((k) => [k, str(formData.get(k))])) as Omit<
      StoryFormValues,
      "cast"
    >),
    cast: ids.map((characterId, i) => ({ characterId, relationship: rels[i] ?? "" })),
  };
}

export function validateStory(
  values: StoryFormValues,
): { ok: true; data: StoryInput } | { ok: false; errors: StoryFieldErrors } {
  const parsed = storyInputSchema.safeParse(values);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: StoryFieldErrors = {};
  for (const issue of parsed.error.issues) {
    const [head, index, field] = issue.path;
    // cast[i].relationship → relationship.i, 그 밖의 cast 문제는 cast
    const key = (
      head === "cast" && field === "relationship" ? `relationship.${String(index)}` : head
    ) as StoryFieldKey;
    errors[key] ??= issue.message;
  }
  return { ok: false, errors };
}

/** 화면에서 보여 줄 글자 칸 하나의 상태. */
export function storyFieldStatus(key: StoryTextKey, raw: string) {
  const { max, required } = STORY_TEXT_FIELDS[key];
  const cleaned = cleanStoryText(key, raw);
  const count = countChars(cleaned);
  return { count, max, over: count > max, missing: required && !isFilled(key, cleaned) };
}

/** 태그 입력 상태(개수·너무 긴 태그). */
export function tagsStatus(raw: string) {
  const tags = parseTags(raw);
  const tooLong = tags.find((t) => countChars(t) > TAG_MAX_CHARS) ?? null;
  return {
    tags,
    count: tags.length,
    over: tags.length > TAG_MAX_COUNT || tooLong !== null,
    tooLong,
  };
}

const orNull = (v: string) => (v === "" ? null : v);

/**
 * 입력값 → DB 행(stories). 빈 칸은 null. 등장 캐릭터와 관계는 story_characters에 따로 쓴다(`toStoryCharacterRow`).
 * `intro_speaker_id`는 쓰지 않는다(M1-2 검수: 인트로가 줄 단위가 되어 줄마다 말하는 쪽이 있다). 항상 null.
 */
export function toStoryRow(input: StoryInput) {
  return {
    title: input.title,
    description: orNull(input.description),
    world_setting: orNull(input.worldSetting),
    scenario: orNull(input.scenario),
    intro: input.intro,
    intro_speaker_id: null,
    tags: input.tags,
    visibility: input.visibility,
  };
}

/**
 * 등장 캐릭터 행들(story_characters), 순서대로 position 0, 1, …. 관계는 "나와 이 캐릭터" 사이라 여기에 둔다.
 * 인트로의 `{{char2}}`는 position 1인 캐릭터다.
 */
export function toStoryCharacterRows(storyId: string, input: StoryInput) {
  return input.cast.map((c, i) => ({
    story_id: storyId,
    character_id: c.characterId,
    position: i,
    relationship: orNull(c.relationship),
  }));
}
