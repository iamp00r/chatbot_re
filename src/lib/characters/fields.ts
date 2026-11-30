import { z } from "zod";

/**
 * 캐릭터 입력칸 정의(F-CR-1~3). 화면(글자 수 표시)과 서버(저장 전 검증)가 같은 정의를 쓴다.
 * 순수 모듈이라 클라이언트에서도 불러올 수 있다.
 *
 * 글자 수는 코드 포인트 기준이다(Postgres `char_length`와 같음). JS의 `.length`는 UTF-16 단위라
 * 이모지 하나를 2자로 센다.
 */

export const CHARACTER_FIELDS = {
  name: { label: "이름", max: 30, required: true, multiline: false },
  tagline: { label: "한 줄 소개", max: 60, required: false, multiline: false },
  // 서술(*행동*)에서 이 캐릭터를 부르는 말. 빈 값 = 이름으로 부른다. 화면은 PRONOUN_OPTIONS 중에서 고른다.
  pronoun: { label: "서술에서 부르는 말", max: 10, required: false, multiline: false },
  appearance: { label: "외형", max: 1000, required: false, multiline: true },
  personality: { label: "성격", max: 1500, required: false, multiline: true },
  speechStyle: { label: "말투", max: 1500, required: true, multiline: true },
  background: { label: "배경", max: 2000, required: false, multiline: true },
  rules: { label: "반드시 지킬 것", max: 1000, required: false, multiline: true },
  // DB check(char_length(example_dialogues) <= 2000)와 같은 값
  exampleDialogues: { label: "예시 대화", max: 2000, required: false, multiline: true },
} as const;

export type CharacterFieldKey = keyof typeof CHARACTER_FIELDS;

/** 지칭 선택지. 값 ""은 "이름으로"(DB null). */
export const PRONOUN_OPTIONS = [
  { value: "", label: "이름으로" },
  { value: "그", label: "그" },
  { value: "그녀", label: "그녀" },
] as const;
const PRONOUN_VALUES: readonly string[] = PRONOUN_OPTIONS.map((o) => o.value);
export const CHARACTER_FIELD_KEYS = Object.keys(CHARACTER_FIELDS) as CharacterFieldKey[];

/** 줄바꿈을 \n으로 맞춘다. HTML 폼은 textarea 줄바꿈을 \r\n으로 보내서, 그대로 세면 화면보다 길어진다. */
export function normalizeText(value: string): string {
  return value.replace(/\r\n?/g, "\n");
}

/** 코드 포인트 수(Postgres char_length와 같은 기준). */
export function countChars(value: string): number {
  return Array.from(value).length;
}

/** 한글 조사: 마지막 글자에 받침이 있으면 a(을·은), 없으면 b(를·는). */
export function josa(word: string, a: string, b: string): string {
  const code = word.charCodeAt(word.length - 1) - 0xac00;
  const hasFinal = code >= 0 && code <= 11171 && code % 28 !== 0;
  return word + (hasFinal ? a : b);
}

export function requiredMessage(key: CharacterFieldKey): string {
  return `${josa(CHARACTER_FIELDS[key].label, "을", "를")} 입력하세요.`;
}

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/; // 탭·줄바꿈 외 제어 문자

/** 저장 전 정리: 줄바꿈 통일, 앞뒤 공백 제거. 한 줄 칸은 연속 공백·줄바꿈을 공백 하나로. */
export function cleanValue(key: CharacterFieldKey, raw: string): string {
  const t = normalizeText(raw).trim();
  return CHARACTER_FIELDS[key].multiline ? t : t.replace(/\s+/g, " ");
}

function field(key: CharacterFieldKey) {
  const { label, max, required } = CHARACTER_FIELDS[key];
  return z
    .string()
    .transform((v) => cleanValue(key, v))
    .refine((v) => !required || v.length > 0, requiredMessage(key))
    .refine(
      (v) => countChars(v) <= max,
      `${josa(label, "은", "는")} ${max.toLocaleString()}자 이하로 입력하세요.`,
    )
    .refine((v) => !CONTROL.test(v), `${label}에 쓸 수 없는 문자가 들어 있습니다.`)
    .refine((v) => key !== "pronoun" || PRONOUN_VALUES.includes(v), "선택지 중에서 고르세요.");
}

export const characterInputSchema = z.object(
  Object.fromEntries(CHARACTER_FIELD_KEYS.map((k) => [k, field(k)])) as {
    [K in CharacterFieldKey]: ReturnType<typeof field>;
  },
);

export type CharacterInput = z.infer<typeof characterInputSchema>;

/** FormData에서 칸 값을 꺼낸다. 없는 칸은 빈 문자열. 파일 등 문자열이 아닌 값도 빈 문자열. */
export function readCharacterForm(formData: FormData): Record<CharacterFieldKey, string> {
  return Object.fromEntries(
    CHARACTER_FIELD_KEYS.map((k) => {
      const v = formData.get(k);
      return [k, typeof v === "string" ? v : ""];
    }),
  ) as Record<CharacterFieldKey, string>;
}

export type FieldErrors = Partial<Record<CharacterFieldKey | "avatar", string>>;

/** 검증 결과를 칸별 첫 오류 메시지로 바꾼다. */
export function validateCharacter(
  values: Record<CharacterFieldKey, string>,
): { ok: true; data: CharacterInput } | { ok: false; errors: FieldErrors } {
  const parsed = characterInputSchema.safeParse(values);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: FieldErrors = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path[0] as CharacterFieldKey;
    errors[key] ??= issue.message;
  }
  return { ok: false, errors };
}

/** 화면에서 즉시 보여 줄 칸 하나의 상태(입력 중 계산). 서버 검증과 같은 정규화를 쓴다. */
export function fieldStatus(key: CharacterFieldKey, raw: string) {
  const { max, required } = CHARACTER_FIELDS[key];
  const count = countChars(cleanValue(key, raw));
  return { count, max, over: count > max, missing: required && count === 0 };
}

/** 입력값(camelCase)을 DB 컬럼(snake_case)으로. 빈 칸은 null로 저장한다. */
export function toCharacterRow(input: Record<CharacterFieldKey, string>) {
  const orNull = (v: string) => (v === "" ? null : v);
  return {
    name: input.name,
    tagline: orNull(input.tagline),
    appearance: orNull(input.appearance),
    personality: orNull(input.personality),
    speech_style: input.speechStyle,
    background: orNull(input.background),
    rules: orNull(input.rules),
    example_dialogues: orNull(input.exampleDialogues),
    pronoun: orNull(input.pronoun),
  };
}
