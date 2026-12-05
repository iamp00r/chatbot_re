"use client";

import { useActionState, useId, useLayoutEffect, useState, useTransition } from "react";

import { saveCharacter, type CharacterFormState } from "@/app/characters/actions";
import { draftCharacter } from "@/app/drafts/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useLeaveGuard } from "@/hooks/use-leave-guard";
import {
  parseExampleDialogue,
  serializeExampleDialogue,
  type DialogueLine,
} from "@/lib/characters/example-dialogue";
import {
  CHARACTER_FIELD_KEYS,
  CHARACTER_FIELDS,
  fieldStatus,
  requiredMessage,
  type CharacterFieldKey,
  type FieldErrors,
} from "@/lib/characters/fields";
import { cn } from "@/lib/utils";

import { AvatarField, useAvatarField } from "./avatar-field";
import { DraftPanel } from "./draft-panel";
import { ExampleDialogueEditor } from "./example-dialogue-editor";

const initialState: CharacterFormState = { error: null, fieldErrors: {} };

/** 칸별 안내 문구와 예시(placeholder). */
const HINTS: Partial<Record<CharacterFieldKey, { hint?: string; placeholder?: string }>> = {
  name: { placeholder: "예: 리아" },
  tagline: {
    hint: "목록에 보이는 소개예요. AI에게는 보내지 않아요.",
    placeholder: "예: 비 오는 날에만 문을 여는 찻집 주인",
  },
  appearance: { placeholder: "키, 머리 모양, 옷차림, 눈에 띄는 특징" },
  personality: { placeholder: "겉으로 보이는 성격과 속마음, 좋아하는 것과 싫어하는 것" },
  speechStyle: {
    hint: "선택. 예시 대화만으로 드러나기 어려운 말투 규칙을 짧게 적어 주세요. 적어 두면 대화가 길어져도 말투가 덜 흔들려요.",
    placeholder: "예: 해요체. 문장 끝을 자주 흐린다. 존댓말이지만 장난스럽다.",
  },
  background: { placeholder: "지금까지 살아온 이야기, 사는 곳, 가족·관계" },
  rules: {
    hint: "대화 내내 꼭 지켜야 할 설정",
    placeholder: "예: 자신의 과거는 먼저 말하지 않는다.",
  },
  exampleDialogues: {
    hint: "평소 상황에서 나와 캐릭터가 주고받는 짧은 대화를 줄마다 적어 주세요. AI가 여기서 말투와 행동을 익혀요. 첫 만남 장면은 피해 주세요. 작품을 만들 때 적는 첫 장면(인트로)과 겹치면 같은 장면이 반복될 수 있어요. (글자 수에는 줄마다 붙는 구분 표시도 들어가요)",
  },
};

const SECTIONS: { title: string; keys: CharacterFieldKey[] }[] = [
  { title: "기본", keys: ["name", "tagline"] },
  { title: "상세", keys: ["appearance", "personality", "background", "rules"] },
  { title: "말투", keys: ["exampleDialogues", "speechStyle"] },
];

/** 새 캐릭터의 예시 대화 시작 모양: 나 → 캐릭터 */
const STARTER_LINES: DialogueLine[] = [
  { role: "user", text: "" },
  { role: "char", text: "" },
];

type Props = {
  characterId?: string;
  initial?: Partial<Record<CharacterFieldKey, string>>;
  initialAvatarUrl?: string | null;
};

export function CharacterForm({ characterId, initial, initialAvatarUrl = null }: Props) {
  const [state, formAction, saving] = useActionState(saveCharacter, initialState);
  // Next.js는 떠난 화면을 숨겨 둔 채 DOM에 남긴다. 새 캐릭터 화면과 수정 화면이 함께 있을 수 있으므로
  // 고정 id("name" 등)를 쓰면 label·aria 연결이 겹친다. 폼마다 고유한 접두어를 붙인다.
  const uid = useId();
  const [, startTransition] = useTransition();

  // 처음 값은 첫 렌더에서 한 번만 정한다. 저장으로 DB 값이 바뀌면 부모가 key를 바꿔 폼을 새로 만든다.
  const [initialValues] = useState(
    () =>
      Object.fromEntries(CHARACTER_FIELD_KEYS.map((k) => [k, initial?.[k] ?? ""])) as Record<
        CharacterFieldKey,
        string
      >,
  );
  const [initialLines] = useState(() => {
    const parsed = parseExampleDialogue(initialValues.exampleDialogues);
    return parsed.length > 0 ? parsed : STARTER_LINES;
  });
  const [values, setValues] = useState(initialValues);
  // 예시 대화 편집기의 줄(빈 줄 포함). values.exampleDialogues는 이것을 저장 형식으로 바꾼 값이다.
  const [lines, setLines] = useState(initialLines);
  // 서버 결과(state)는 지울 수 없으므로, 이번 화면에서 제출했을 때만 보여 준다
  const [submitted, setSubmitted] = useState(false);
  // 제출 뒤에 다시 고친 칸은 서버 오류를 숨긴다
  const [editedSinceSubmit, setEditedSinceSubmit] = useState<Set<string>>(new Set());
  const [clientErrors, setClientErrors] = useState<FieldErrors>({});

  const avatar = useAvatarField(initialAvatarUrl, () =>
    setEditedSinceSubmit((s) => new Set(s).add("avatar")),
  );
  const resetAvatar = avatar.reset;

  const dirty = avatar.dirty || CHARACTER_FIELD_KEYS.some((k) => values[k] !== initialValues[k]);
  useLeaveGuard(dirty);

  // Next.js(Cache Components)는 떠난 화면을 지우지 않고 숨겨 둔다(Activity). 숨겨질 때 입력을 처음 값으로 되돌려,
  // 나갔다 돌아왔을 때 저장하지 않은 수정(한도를 넘은 글 포함)이 남아 있지 않게 한다.
  useLayoutEffect(() => {
    return () => {
      setValues(initialValues);
      setLines(initialLines);
      resetAvatar();
      setClientErrors({});
      setEditedSinceSubmit(new Set());
      setSubmitted(false);
    };
  }, [initialValues, initialLines, resetAvatar]);

  const statuses = Object.fromEntries(
    CHARACTER_FIELD_KEYS.map((k) => [k, fieldStatus(k, values[k])]),
  ) as Record<CharacterFieldKey, ReturnType<typeof fieldStatus>>;
  const anyOver = CHARACTER_FIELD_KEYS.some((k) => statuses[k].over);

  function errorFor(key: CharacterFieldKey | "avatar"): string | undefined {
    if (clientErrors[key]) return clientErrors[key];
    if (!submitted || editedSinceSubmit.has(key)) return undefined;
    return state.fieldErrors[key];
  }

  function updateLines(next: DialogueLine[]) {
    setLines(next);
    update("exampleDialogues", serializeExampleDialogue(next));
  }

  function update(key: CharacterFieldKey, value: string) {
    setValues((v) => ({ ...v, [key]: value }));
    setEditedSinceSubmit((s) => new Set(s).add(key));
    setClientErrors((c) => without(c, key));
  }

  /** AI 초안(M2.5-2)을 폼에 채운다. 저장은 사용자가 한다 */
  function applyDraft(draft: Record<CharacterFieldKey, string>) {
    setValues(draft);
    const parsed = parseExampleDialogue(draft.exampleDialogues);
    setLines(parsed.length > 0 ? parsed : STARTER_LINES);
    setEditedSinceSubmit(new Set(CHARACTER_FIELD_KEYS));
    setClientErrors({});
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
    avatar.appendTo(fd);
    setEditedSinceSubmit(new Set());
    setSubmitted(true);
    startTransition(() => formAction(fd));
  }

  const avatarError = avatar.error ?? errorFor("avatar");
  const hasClientErrors = Object.keys(clientErrors).length > 0 || avatar.error !== null;

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-10">
      {/* 새 캐릭터에만: 이미 있는 캐릭터의 칸을 한꺼번에 바꾸지 않게 */}
      {!characterId && (
        <DraftPanel
          idPrefix={uid}
          title="AI로 초안 만들기"
          hint="만들고 싶은 캐릭터를 대충 적으면 AI가 아래 칸을 모두 채워요(이미 적은 칸도 바뀌어요). 채운 뒤 고쳐서 저장하세요."
          placeholder="예: 무뚝뚝하지만 은근히 챙겨 주는 20대 후반 카페 사장. 고양이를 좋아한다."
          run={draftCharacter}
          onApply={applyDraft}
        />
      )}
      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">아바타</h2>
        <AvatarField id={`${uid}-avatar`} field={avatar} error={avatarError} />
      </section>

      {SECTIONS.map((section) => (
        <section key={section.title} className="flex flex-col gap-6">
          <h2 className="text-lg font-semibold">{section.title}</h2>
          {section.keys.map((key) => (
            <Field
              key={key}
              idPrefix={uid}
              name={key}
              value={values[key]}
              status={statuses[key]}
              error={errorFor(key)}
              onChange={(v) => update(key, v)}
              renderInput={
                key === "exampleDialogues"
                  ? ({ describedBy, invalid }) => (
                      <ExampleDialogueEditor
                        idPrefix={uid}
                        lines={lines}
                        characterName={values.name}
                        invalid={invalid}
                        describedBy={describedBy}
                        onChange={updateLines}
                      />
                    )
                  : undefined
              }
            />
          ))}
        </section>
      ))}

      <div className="sticky bottom-0 flex flex-col gap-2 border-t bg-background py-4">
        {(submitted && state.error && editedSinceSubmit.size === 0) ||
        hasClientErrors ||
        anyOver ? (
          <p role="alert" className="text-sm text-destructive">
            {anyOver
              ? "글자 수 한도를 넘은 칸이 있어 저장할 수 없어요."
              : hasClientErrors
                ? "입력 내용을 확인하세요."
                : state.error}
          </p>
        ) : null}
        <Button type="submit" disabled={saving || avatar.busy || anyOver} className="self-start">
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
  idPrefix,
  name,
  value,
  status,
  error,
  onChange,
  renderInput,
}: {
  idPrefix: string;
  name: CharacterFieldKey;
  value: string;
  status: ReturnType<typeof fieldStatus>;
  error?: string;
  onChange: (value: string) => void;
  /** 기본 입력칸 대신 그릴 것(예시 대화 편집기) */
  renderInput?: (a: { describedBy: string; invalid: boolean }) => React.ReactNode;
}) {
  const def = CHARACTER_FIELDS[name];
  const hint = HINTS[name];
  const inputId = `${idPrefix}-${name}`;
  const labelId = `${inputId}-label`;
  const counterId = `${inputId}-count`;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const describedBy = [hint?.hint ? hintId : null, counterId, error ? errorId : null]
    .filter(Boolean)
    .join(" ");
  const common = {
    id: inputId,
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
        <Label htmlFor={renderInput ? undefined : inputId} id={labelId}>
          {def.label}
          {def.required && (
            <span aria-hidden className="-ml-1.5 text-destructive">
              *
            </span>
          )}
        </Label>
        {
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
        }
      </div>
      {hint?.hint && (
        <p id={hintId} className="text-xs text-muted-foreground">
          {hint.hint}
        </p>
      )}
      {renderInput ? (
        renderInput({ describedBy, invalid: Boolean(error || status.over) })
      ) : def.multiline ? (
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
