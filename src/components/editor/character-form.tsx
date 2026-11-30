"use client";

import { useActionState, useState, useTransition } from "react";

import { saveCharacter, type CharacterFormState } from "@/app/characters/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { checkAvatarFile } from "@/lib/characters/avatar";
import {
  CHARACTER_FIELD_KEYS,
  CHARACTER_FIELDS,
  fieldStatus,
  requiredMessage,
  type CharacterFieldKey,
  type FieldErrors,
} from "@/lib/characters/fields";
import { resizeAvatar } from "@/lib/characters/resize";
import { cn } from "@/lib/utils";

const initialState: CharacterFormState = { error: null, fieldErrors: {} };

/** 칸별 안내 문구와 예시(placeholder). */
const HINTS: Partial<Record<CharacterFieldKey, { hint?: string; placeholder?: string }>> = {
  name: { placeholder: "예: 리아" },
  tagline: {
    hint: "목록에 보이는 소개예요. AI에게는 보내지 않아요.",
    placeholder: "예: 비 오는 날에만 문을 여는 찻집 주인",
  },
  pronoun: { hint: "서술에서 이 캐릭터를 부르는 말", placeholder: "예: 그녀" },
  appearance: { placeholder: "키, 머리 모양, 옷차림, 눈에 띄는 특징" },
  personality: { placeholder: "겉으로 보이는 성격과 속마음, 좋아하는 것과 싫어하는 것" },
  speechStyle: {
    hint: "말투 이름(예: 해요체) + 규칙 + 예시 대사 2~3개를 적으면 가장 잘 지켜져요.",
    placeholder:
      '해요체. 문장 끝을 자주 흐린다. 존댓말이지만 장난스럽다.\n"오늘도 오셨네요…? 비가 와서 그런가."\n"그건 비밀이에요. 아직은요."',
  },
  background: { placeholder: "지금까지 살아온 이야기, 사는 곳, 가족·관계" },
  rules: {
    hint: "대화 내내 꼭 지켜야 할 설정",
    placeholder: "예: 자신의 과거는 먼저 말하지 않는다.",
  },
  exampleDialogues: {
    hint: "선택. 인트로(첫 장면)와 겹치지 않는 다른 상황으로 적어 주세요. 같은 장면이 반복되는 걸 막아요.",
    placeholder:
      '{{user}}: 여기 메뉴는 뭐가 있어요?\n리아: "오늘은 딸기우유뿐이에요. 비 오는 날 전용이거든요."',
  },
};

const SECTIONS: { title: string; keys: CharacterFieldKey[] }[] = [
  { title: "기본", keys: ["name", "tagline", "pronoun"] },
  { title: "상세", keys: ["appearance", "personality", "speechStyle", "background", "rules"] },
  { title: "예시 대화", keys: ["exampleDialogues"] },
];

type Props = {
  characterId?: string;
  initial?: Partial<Record<CharacterFieldKey, string>>;
  initialAvatarUrl?: string | null;
};

export function CharacterForm({ characterId, initial, initialAvatarUrl = null }: Props) {
  const [state, formAction, saving] = useActionState(saveCharacter, initialState);
  const [, startTransition] = useTransition();

  const [values, setValues] = useState<Record<CharacterFieldKey, string>>(
    () =>
      Object.fromEntries(CHARACTER_FIELD_KEYS.map((k) => [k, initial?.[k] ?? ""])) as Record<
        CharacterFieldKey,
        string
      >,
  );
  // 제출 뒤에 다시 고친 칸은 서버 오류를 숨긴다
  const [editedSinceSubmit, setEditedSinceSubmit] = useState<Set<string>>(new Set());
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});

  const [avatarFile, setAvatarFile] = useState<File | null>(null);
  const [avatarPreview, setAvatarPreview] = useState<string | null>(initialAvatarUrl);
  const [removeAvatar, setRemoveAvatar] = useState(false);
  const [avatarBusy, setAvatarBusy] = useState(false);

  const statuses = Object.fromEntries(
    CHARACTER_FIELD_KEYS.map((k) => [k, fieldStatus(k, values[k])]),
  ) as Record<CharacterFieldKey, ReturnType<typeof fieldStatus>>;
  const anyOver = CHARACTER_FIELD_KEYS.some((k) => statuses[k].over);

  function errorFor(key: CharacterFieldKey | "avatar"): string | undefined {
    if (clientErrors[key]) return clientErrors[key];
    if (editedSinceSubmit.has(key)) return undefined;
    return state.fieldErrors[key];
  }

  function update(key: CharacterFieldKey, value: string) {
    setValues((v) => ({ ...v, [key]: value }));
    setEditedSinceSubmit((s) => new Set(s).add(key));
    setClientErrors((c) => without(c, key));
  }

  async function onPickAvatar(e: React.ChangeEvent<HTMLInputElement>) {
    const picked = e.target.files?.[0];
    e.target.value = ""; // 같은 파일을 다시 골라도 change가 나게
    if (!picked) return;
    setEditedSinceSubmit((s) => new Set(s).add("avatar"));
    setAvatarBusy(true);
    try {
      let file = picked;
      try {
        file = await resizeAvatar(picked);
      } catch {
        // 줄이지 못하면 원본 그대로(아래 검사에서 크기·형식을 거른다)
      }
      const problem = checkAvatarFile(file);
      if (problem) {
        setClientErrors((c) => ({ ...c, avatar: problem }));
        return;
      }
      setClientErrors((c) => without(c, "avatar"));
      setAvatarFile(file);
      setRemoveAvatar(false);
      setAvatarPreview(URL.createObjectURL(file));
    } finally {
      setAvatarBusy(false);
    }
  }

  function onRemoveAvatar() {
    setAvatarFile(null);
    setAvatarPreview(null);
    setRemoveAvatar(true);
    setClientErrors((c) => without(c, "avatar"));
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    // form action 대신 직접 보낸다: React는 action 제출 뒤 폼을 초기화하는데, 줄인 아바타 파일은 state에 있고
    // 검증 오류로 돌아왔을 때 입력이 지워지면 안 되기 때문이다.
    e.preventDefault();
    const missing: FieldErrors = {};
    for (const k of CHARACTER_FIELD_KEYS) {
      if (statuses[k].missing) missing[k] = requiredMessage(k);
    }
    if (Object.keys(missing).length > 0 || anyOver) {
      setClientErrors((c) => ({ ...c, ...missing }));
      return;
    }
    const fd = new FormData();
    if (characterId) fd.set("id", characterId);
    for (const k of CHARACTER_FIELD_KEYS) fd.set(k, values[k]);
    if (avatarFile) fd.set("avatar", avatarFile);
    if (removeAvatar) fd.set("removeAvatar", "1");
    setEditedSinceSubmit(new Set());
    startTransition(() => formAction(fd));
  }

  const avatarError = errorFor("avatar");
  const hasClientErrors = Object.keys(clientErrors).length > 0;

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-10">
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">아바타</h2>
        <div className="flex items-center gap-4">
          <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-xs text-muted-foreground">
            {avatarPreview ? (
              // 미리보기(blob:)와 Supabase 공개 주소를 함께 쓰므로 next/image 대신 img
              // eslint-disable-next-line @next/next/no-img-element
              <img src={avatarPreview} alt="아바타 미리보기" className="size-full object-cover" />
            ) : (
              "없음"
            )}
          </div>
          <div className="flex flex-col gap-2">
            <div className="flex gap-2">
              <Label
                htmlFor="avatar"
                className="inline-flex h-8 cursor-pointer items-center rounded-md border px-3 shadow-xs hover:bg-accent"
              >
                {avatarBusy ? "준비 중…" : "이미지 고르기"}
              </Label>
              <input
                id="avatar"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={onPickAvatar}
                aria-describedby="avatar-hint"
                aria-invalid={avatarError ? true : undefined}
              />
              {avatarPreview && (
                <Button type="button" variant="ghost" size="sm" onClick={onRemoveAvatar}>
                  지우기
                </Button>
              )}
            </div>
            <p id="avatar-hint" className="text-xs text-muted-foreground">
              PNG·JPG·WEBP. 가운데를 정사각형으로 잘라 512px로 줄여 올려요.
            </p>
            {avatarError && (
              <p role="alert" className="text-sm text-destructive">
                {avatarError}
              </p>
            )}
          </div>
        </div>
      </section>

      {SECTIONS.map((section) => (
        <section key={section.title} className="flex flex-col gap-6">
          <h2 className="text-lg font-semibold">{section.title}</h2>
          {section.keys.map((key) => (
            <Field
              key={key}
              name={key}
              value={values[key]}
              status={statuses[key]}
              error={errorFor(key)}
              onChange={(v) => update(key, v)}
            />
          ))}
        </section>
      ))}

      <div className="sticky bottom-0 flex flex-col gap-2 border-t bg-background py-4">
        {(state.error && editedSinceSubmit.size === 0) || hasClientErrors || anyOver ? (
          <p role="alert" className="text-sm text-destructive">
            {anyOver
              ? "글자 수 한도를 넘은 칸이 있어 저장할 수 없어요."
              : (state.error ?? "입력 내용을 확인하세요.")}
          </p>
        ) : null}
        <Button type="submit" disabled={saving || avatarBusy || anyOver} className="self-start">
          {saving ? "저장 중…" : characterId ? "저장" : "만들기"}
        </Button>
      </div>
    </form>
  );
}

function without(errors: FieldErrors, key: keyof FieldErrors): FieldErrors {
  const next = { ...errors };
  delete next[key];
  return next;
}

function Field({
  name,
  value,
  status,
  error,
  onChange,
}: {
  name: CharacterFieldKey;
  value: string;
  status: ReturnType<typeof fieldStatus>;
  error?: string;
  onChange: (value: string) => void;
}) {
  const def = CHARACTER_FIELDS[name];
  const hint = HINTS[name];
  const counterId = `${name}-count`;
  const hintId = `${name}-hint`;
  const errorId = `${name}-error`;
  const describedBy = [hint?.hint ? hintId : null, counterId, error ? errorId : null]
    .filter(Boolean)
    .join(" ");
  const common = {
    id: name,
    name,
    value,
    placeholder: hint?.placeholder,
    required: def.required,
    "aria-invalid": error || status.over ? true : undefined,
    "aria-describedby": describedBy,
  } as const;

  return (
    <div className="flex flex-col gap-2">
      <div className="flex items-baseline justify-between gap-4">
        <Label htmlFor={name}>
          {def.label}
          {def.required && (
            <span aria-hidden className="-ml-1.5 text-destructive">
              *
            </span>
          )}
        </Label>
        <span
          id={counterId}
          className={cn(
            "text-xs text-muted-foreground tabular-nums",
            status.over && "font-medium text-destructive",
          )}
        >
          {status.count.toLocaleString()} / {status.max.toLocaleString()}자
          {status.over && ` (${(status.count - status.max).toLocaleString()}자 초과)`}
        </span>
      </div>
      {hint?.hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint.hint}
        </p>
      )}
      {def.multiline ? (
        <Textarea
          {...common}
          rows={name === "exampleDialogues" || name === "background" ? 8 : 4}
          className="max-h-[50vh]"
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input {...common} onChange={(e) => onChange(e.target.value)} />
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
