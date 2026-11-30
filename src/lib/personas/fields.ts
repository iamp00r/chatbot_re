import { z } from "zod";

import { countChars, josa, normalizeText } from "@/lib/characters/fields";

/**
 * 페르소나(대화 속 "나") 입력칸 정의(F-CH-5). 화면(글자 수 표시)과 서버(저장 전 검증)가 같은 정의를 쓴다.
 * 한도는 DB check(`20261130000003_personas.sql`)와 같다. 순수 모듈이라 클라이언트에서도 불러올 수 있다.
 */

export const PERSONA_FIELDS = {
  name: { label: "이름", max: 30, required: true, multiline: false },
  description: { label: "설명", max: 1000, required: false, multiline: true },
} as const;

export type PersonaFieldKey = keyof typeof PERSONA_FIELDS;

export const PERSONA_FIELD_KEYS = Object.keys(PERSONA_FIELDS) as PersonaFieldKey[];

export type PersonaFormValues = Record<PersonaFieldKey, string> & { isDefault: boolean };

export type PersonaFieldErrors = Partial<Record<PersonaFieldKey | "avatar", string>>;

const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/; // 탭·줄바꿈 외 제어 문자

/** 저장 전 정리: 줄바꿈 통일, 앞뒤 공백 제거. 한 줄 칸은 연속 공백·줄바꿈을 공백 하나로. */
export function cleanPersonaValue(key: PersonaFieldKey, raw: string): string {
  const t = normalizeText(raw).trim();
  return PERSONA_FIELDS[key].multiline ? t : t.replace(/\s+/g, " ");
}

export function personaRequiredMessage(key: PersonaFieldKey): string {
  return `${josa(PERSONA_FIELDS[key].label, "을", "를")} 입력하세요.`;
}

function field(key: PersonaFieldKey) {
  const { label, max, required } = PERSONA_FIELDS[key];
  return z
    .string()
    .transform((v) => cleanPersonaValue(key, v))
    .refine((v) => !required || v.length > 0, personaRequiredMessage(key))
    .refine(
      (v) => countChars(v) <= max,
      `${josa(label, "은", "는")} ${max.toLocaleString()}자 이하로 입력하세요.`,
    )
    .refine((v) => !CONTROL.test(v), `${label}에 쓸 수 없는 문자가 들어 있습니다.`);
}

export const personaInputSchema = z.object({
  name: field("name"),
  description: field("description"),
  isDefault: z.boolean(),
});

export type PersonaInput = z.infer<typeof personaInputSchema>;

/** FormData에서 값을 꺼낸다. 없는 칸은 빈 문자열, 기본 체크는 "1"일 때만 true. */
export function readPersonaForm(formData: FormData): PersonaFormValues {
  const text = (k: string) => {
    const v = formData.get(k);
    return typeof v === "string" ? v : "";
  };
  return {
    name: text("name"),
    description: text("description"),
    isDefault: formData.get("isDefault") === "1",
  };
}

export function validatePersona(
  values: PersonaFormValues,
): { ok: true; data: PersonaInput } | { ok: false; errors: PersonaFieldErrors } {
  const parsed = personaInputSchema.safeParse(values);
  if (parsed.success) return { ok: true, data: parsed.data };
  const errors: PersonaFieldErrors = {};
  for (const issue of parsed.error.issues) {
    const key = issue.path[0] as PersonaFieldKey;
    errors[key] ??= issue.message;
  }
  return { ok: false, errors };
}

/** 화면에서 즉시 보여 줄 칸 하나의 상태. 서버 검증과 같은 정규화를 쓴다. */
export function personaFieldStatus(key: PersonaFieldKey, raw: string) {
  const { max, required } = PERSONA_FIELDS[key];
  const cleaned = cleanPersonaValue(key, raw);
  const count = countChars(cleaned);
  return { count, max, over: count > max, missing: required && cleaned.length === 0 };
}

/**
 * 입력값을 DB 행으로. 빈 설명은 null.
 * is_default는 "기본으로 정하기"를 골랐을 때만 true로 보낸다. false를 보내지 않는 이유: 기본을 끄는 것은
 * 다른 페르소나를 기본으로 골라서만 한다(기본이 하나도 없는 상태를 만들지 않게). 첫 페르소나는 DB가 기본으로 만든다.
 */
export function toPersonaRow(input: PersonaInput) {
  return {
    name: input.name,
    description: input.description === "" ? null : input.description,
    ...(input.isDefault ? { is_default: true } : {}),
  };
}

/**
 * 채팅방을 만들 때 미리 골라 둘 페르소나: 기본 페르소나, 없으면 첫 번째, 하나도 없으면 null.
 * DB도 persona_id를 비우면 기본을 넣지만(rooms_persona 트리거), 화면에서 미리 보여 주려고 같은 규칙을 둔다.
 */
export function pickDefaultPersona<T extends { id: string; isDefault: boolean }>(
  personas: readonly T[],
): T | null {
  return personas.find((p) => p.isDefault) ?? personas[0] ?? null;
}
