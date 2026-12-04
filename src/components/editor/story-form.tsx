"use client";

import { useActionState, useId, useLayoutEffect, useState, useTransition } from "react";

import { draftStory } from "@/app/drafts/actions";
import { saveStory, type StoryFormState } from "@/app/stories/actions";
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
  STORY_TEXT_FIELDS,
  STORY_TEXT_KEYS,
  TAG_MAX_CHARS,
  TAG_MAX_COUNT,
  VISIBILITIES,
  VISIBILITY_LABELS,
  storyFieldStatus,
  storyRequiredMessage,
  tagsStatus,
  type StoryFieldErrors,
  type StoryFieldKey,
  type StoryFormValues,
  type StoryTextKey,
} from "@/lib/stories/fields";
import { findIntroOverlap } from "@/lib/stories/intro-overlap";
import { cn } from "@/lib/utils";

import { DraftPanel } from "./draft-panel";
import { ExampleDialogueEditor } from "./example-dialogue-editor";

const initialState: StoryFormState = { error: null, fieldErrors: {} };

const HINTS: Partial<Record<StoryTextKey, { hint?: string; placeholder?: string }>> = {
  title: { placeholder: "예: 비 오는 날의 찻집" },
  description: {
    hint: "작품 보기 화면에 보이는 소개예요. AI에게는 보내지 않아요.",
    placeholder: "어떤 이야기인지 한두 문장으로",
  },
  worldSetting: {
    hint: "선택. 시대, 장소, 이 세계만의 규칙. 대화 내내 AI가 참고해요.",
    placeholder: "예: 현대 서울. 골목 끝 찻집 '해무'는 비 오는 날에만 문을 연다.",
  },
  scenario: {
    hint: "선택. 대화가 시작되는 시점의 상황이에요.",
    placeholder: "예: 퇴근길에 갑자기 쏟아진 비를 피해 처음 보는 찻집에 들어왔다.",
  },
  relationship: {
    hint: "선택. 이 작품에서 나(사용자)와 이 캐릭터가 어떤 사이인지 적어 주세요. 캐릭터 설정이 아니라 작품마다 다른 관계예요.",
    placeholder: "예: 처음 만난 손님과 주인. 캐릭터는 나를 어디서 본 것 같다고 느낀다.",
  },
  intro: {
    hint: "대화를 시작하면 처음 보이는 장면이에요. 줄마다 내레이션·나·캐릭터를 골라 적어요. 내레이션이나 캐릭터 줄이 한 줄 이상 있어야 해요. (글자 수에는 줄마다 붙는 구분 표시도 들어가요)",
  },
};

const SECTIONS: { title: string; keys: StoryTextKey[] }[] = [
  { title: "기본", keys: ["title", "description"] },
  { title: "설정", keys: ["worldSetting", "scenario"] },
];

export type CharacterChoice = {
  id: string;
  name: string;
  avatarUrl: string | null;
  exampleDialogues: string;
};

type Props = {
  storyId?: string;
  initial?: Partial<StoryFormValues>;
  characters: CharacterChoice[];
};

const EMPTY: StoryFormValues = {
  title: "",
  description: "",
  worldSetting: "",
  scenario: "",
  relationship: "",
  intro: "",
  tags: "",
  characterId: "",
  visibility: "private",
};

/** 새 작품 인트로의 시작 모양: 내레이션 → 캐릭터 */
const STARTER_LINES: DialogueLine[] = [
  { role: "narrator", text: "" },
  { role: "char", text: "" },
];

export function StoryForm({ storyId, initial, characters }: Props) {
  const [state, formAction, saving] = useActionState(saveStory, initialState);
  const uid = useId();
  const [, startTransition] = useTransition();

  const [initialValues] = useState<StoryFormValues>(() => ({
    ...EMPTY,
    // 캐릭터가 하나뿐이면 미리 골라 둔다
    characterId: characters.length === 1 ? characters[0].id : "",
    ...initial,
  }));
  const [initialLines] = useState(() => {
    const parsed = parseExampleDialogue(initialValues.intro);
    return parsed.length > 0 ? parsed : STARTER_LINES;
  });
  const [values, setValues] = useState(initialValues);
  // 인트로 편집기의 줄(빈 줄 포함). values.intro는 이것을 저장 형식으로 바꾼 값이다
  const [lines, setLines] = useState(initialLines);
  const [submitted, setSubmitted] = useState(false);
  const [editedSinceSubmit, setEditedSinceSubmit] = useState<Set<string>>(new Set());
  const [clientErrors, setClientErrors] = useState<StoryFieldErrors>({});

  const keys = Object.keys(EMPTY) as StoryFieldKey[];
  const dirty = keys.some((k) => values[k] !== initialValues[k]);
  useLeaveGuard(dirty);

  // 화면이 숨겨질 때(Activity) 저장하지 않은 입력을 버린다(캐릭터 폼과 같은 이유)
  useLayoutEffect(() => {
    return () => {
      setValues(initialValues);
      setLines(initialLines);
      setClientErrors({});
      setEditedSinceSubmit(new Set());
      setSubmitted(false);
    };
  }, [initialValues, initialLines]);

  const statuses = Object.fromEntries(
    STORY_TEXT_KEYS.map((k) => [k, storyFieldStatus(k, values[k])]),
  ) as Record<StoryTextKey, ReturnType<typeof storyFieldStatus>>;
  const tags = tagsStatus(values.tags);
  const anyOver = STORY_TEXT_KEYS.some((k) => statuses[k].over) || tags.over;

  const selected = characters.find((c) => c.id === values.characterId) ?? null;
  const overlap = selected ? findIntroOverlap(values.intro, selected.exampleDialogues) : null;

  function errorFor(key: StoryFieldKey): string | undefined {
    if (clientErrors[key]) return clientErrors[key];
    if (!submitted || editedSinceSubmit.has(key)) return undefined;
    return state.fieldErrors[key];
  }

  function update(key: StoryFieldKey, value: string) {
    setValues((v) => ({ ...v, [key]: value }));
    setEditedSinceSubmit((s) => new Set(s).add(key));
    setClientErrors((c) => {
      const next = { ...c };
      delete next[key];
      return next;
    });
  }

  /** AI 초안(M2.5-3)을 폼에 채운다. 등장 캐릭터·공개 범위는 그대로, 저장은 사용자가 한다 */
  function applyDraft(draft: Record<StoryTextKey | "tags", string>) {
    setValues((v) => ({ ...v, ...draft }));
    const parsed = parseExampleDialogue(draft.intro);
    setLines(parsed.length > 0 ? parsed : STARTER_LINES);
    setEditedSinceSubmit(new Set([...STORY_TEXT_KEYS, "tags"]));
    setClientErrors({});
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const missing: StoryFieldErrors = {};
    for (const k of STORY_TEXT_KEYS) {
      if (statuses[k].missing) missing[k] = storyRequiredMessage(k);
    }
    if (!selected) missing.characterId = storyRequiredMessage("characterId");
    if (Object.keys(missing).length > 0 || anyOver) {
      setClientErrors((c) => ({ ...c, ...missing }));
      return;
    }
    const fd = new FormData();
    if (storyId) fd.set("id", storyId);
    for (const k of keys) fd.set(k, values[k]);
    setEditedSinceSubmit(new Set());
    setSubmitted(true);
    startTransition(() => formAction(fd));
  }

  const hasClientErrors = Object.keys(clientErrors).length > 0;
  const characterError = errorFor("characterId");
  const tagsError = errorFor("tags");

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-10">
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-3 text-lg font-semibold">
          등장 캐릭터
          <span aria-hidden className="ml-0.5 text-destructive">
            *
          </span>
        </legend>
        <p className="text-xs text-muted-foreground">
          지금은 1명만 등장시킬 수 있어요. 내 캐릭터 중에서 골라 주세요.
        </p>
        <div className="grid gap-2 sm:grid-cols-2">
          {characters.map((c) => (
            <label
              key={c.id}
              className={cn(
                "flex cursor-pointer items-center gap-3 rounded-lg border p-3 hover:bg-accent has-[:focus-visible]:ring-[3px] has-[:focus-visible]:ring-ring/50",
                values.characterId === c.id && "border-primary bg-accent",
              )}
            >
              <input
                type="radio"
                name={`${uid}-character`}
                value={c.id}
                checked={values.characterId === c.id}
                onChange={() => update("characterId", c.id)}
                className="sr-only"
              />
              <span
                aria-hidden
                className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-sm text-muted-foreground"
              >
                {c.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={c.avatarUrl} alt="" className="size-full object-cover" />
                ) : (
                  c.name.slice(0, 1)
                )}
              </span>
              <span className="font-medium">{c.name}</span>
            </label>
          ))}
        </div>
        {characterError && (
          <p role="alert" className="text-sm text-destructive">
            {characterError}
          </p>
        )}
      </fieldset>

      {/* 새 작품에만: 고른 캐릭터에 맞춰 작품 칸을 채운다(등장 캐릭터는 그대로) */}
      {!storyId && (
        <DraftPanel
          idPrefix={uid}
          title="AI로 초안 만들기"
          hint="고른 캐릭터에 맞춰 AI가 제목·세계관·시작 상황·관계·인트로·태그를 채워요(이미 적은 칸도 바뀌어요). 원하는 이야기를 적으면 반영하고, 비워 두면 캐릭터에 어울리게 지어요."
          placeholder="예: 비 오는 날 우연히 다시 만난 소꿉친구. 잔잔한 일상물."
          ideaOptional
          blockedReason={selected ? null : "등장 캐릭터를 먼저 골라 주세요."}
          run={(idea) => draftStory(values.characterId, idea)}
          onApply={applyDraft}
        />
      )}

      {selected && (
        <section className="flex flex-col gap-6">
          <h2 className="text-lg font-semibold">관계</h2>
          {/* 관계는 등장 캐릭터마다 따로 적는다. 다인캐(M3)에서는 고른 캐릭터 수만큼 칸이 생긴다 */}
          <TextField
            idPrefix={uid}
            name="relationship"
            label={`나와 ${selected.name}의 관계`}
            value={values.relationship}
            status={statuses.relationship}
            error={errorFor("relationship")}
            onChange={(v) => update("relationship", v)}
          />
        </section>
      )}

      {SECTIONS.map((section) => (
        <section key={section.title} className="flex flex-col gap-6">
          <h2 className="text-lg font-semibold">{section.title}</h2>
          {section.keys.map((key) => (
            <TextField
              key={key}
              idPrefix={uid}
              name={key}
              value={values[key]}
              status={statuses[key]}
              error={errorFor(key)}
              onChange={(v) => update(key, v)}
            />
          ))}
          {section.title === "기본" && (
            <div className="flex flex-col gap-2">
              <div className="flex items-baseline justify-between gap-4">
                <Label htmlFor={`${uid}-tags`}>태그</Label>
                <span
                  id={`${uid}-tags-count`}
                  className={cn(
                    "text-xs text-muted-foreground tabular-nums",
                    tags.count > TAG_MAX_COUNT && "font-medium text-destructive",
                  )}
                >
                  {tags.count} / {TAG_MAX_COUNT}개
                </span>
              </div>
              <p id={`${uid}-tags-hint`} className="text-xs text-muted-foreground">
                선택. 쉼표로 나눠 적어요. 태그 하나는 {TAG_MAX_CHARS}자까지.
              </p>
              <Input
                id={`${uid}-tags`}
                value={values.tags}
                placeholder="예: 일상, 힐링, 현대"
                aria-describedby={`${uid}-tags-hint ${uid}-tags-count`}
                aria-invalid={tags.over || tagsError ? true : undefined}
                onChange={(e) => update("tags", e.target.value)}
              />
              {tags.tooLong && (
                <p role="alert" className="text-sm text-destructive">
                  &lsquo;{tags.tooLong}&rsquo; 태그가 {TAG_MAX_CHARS}자를 넘어요.
                </p>
              )}
              {tagsError && !tags.tooLong && (
                <p role="alert" className="text-sm text-destructive">
                  {tagsError}
                </p>
              )}
            </div>
          )}
        </section>
      ))}

      <section className="flex flex-col gap-6">
        <h2 className="text-lg font-semibold">인트로</h2>
        <TextField
          idPrefix={uid}
          name="intro"
          value={values.intro}
          status={statuses.intro}
          error={errorFor("intro")}
          onChange={(v) => update("intro", v)}
          renderInput={({ describedBy, invalid }) => (
            <ExampleDialogueEditor
              idPrefix={`${uid}-intro`}
              lines={lines}
              characterName={selected?.name ?? ""}
              invalid={invalid}
              describedBy={describedBy}
              onChange={(next) => {
                setLines(next);
                update("intro", serializeExampleDialogue(next));
              }}
            />
          )}
          warning={
            overlap
              ? `인트로가 ${selected?.name ?? "캐릭터"}의 예시 대화 “${shorten(overlap.line)}”와 많이 겹쳐요. 같은 장면이 반복될 수 있으니 인트로나 예시 대화 중 하나를 바꾸는 걸 권해요. (저장은 할 수 있어요)`
              : undefined
          }
        />
      </section>

      <fieldset className="flex flex-col gap-3">
        <legend className="mb-3 text-lg font-semibold">공개 범위</legend>
        <div className="flex flex-col gap-2 text-sm">
          {VISIBILITIES.map((v) => (
            <label key={v} className="flex items-start gap-2">
              <input
                type="radio"
                name={`${uid}-visibility`}
                className="mt-1"
                checked={values.visibility === v}
                onChange={() => update("visibility", v)}
              />
              <span className="flex flex-col">
                <span className="font-medium">{VISIBILITY_LABELS[v]}</span>
                <span className="text-xs text-muted-foreground">
                  {v === "private"
                    ? "나만 볼 수 있어요."
                    : "작품 주소를 아는 사람(로그인 필요)이 작품 소개·등장인물·인트로를 볼 수 있어요. 세계관·시작 상황·관계와 캐릭터 상세 설정은 보이지 않아요. 목록이나 검색에는 나오지 않아요."}
                </span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="sticky bottom-0 flex flex-col gap-2 border-t bg-background py-4">
        {(submitted && state.error && editedSinceSubmit.size === 0) ||
        hasClientErrors ||
        anyOver ? (
          <p role="alert" className="text-sm text-destructive">
            {anyOver
              ? "글자 수(또는 태그 개수) 한도를 넘은 칸이 있어 저장할 수 없어요."
              : hasClientErrors
                ? "입력 내용을 확인하세요."
                : state.error}
          </p>
        ) : null}
        <Button type="submit" disabled={saving || anyOver} className="self-start">
          {saving ? "저장 중…" : storyId ? "저장" : "만들기"}
        </Button>
      </div>
    </form>
  );
}

function shorten(text: string, max = 40): string {
  const chars = Array.from(text.replace(/\s+/g, " "));
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : chars.join("");
}

function TextField({
  idPrefix,
  name,
  value,
  label,
  status,
  error,
  warning,
  onChange,
  renderInput,
}: {
  idPrefix: string;
  name: StoryTextKey;
  /** 칸 이름을 바꿔 보여 줄 때(예: "나와 리아의 관계") */
  label?: string;
  value: string;
  status: ReturnType<typeof storyFieldStatus>;
  error?: string;
  warning?: string;
  onChange: (value: string) => void;
  /** 기본 입력칸 대신 그릴 것(인트로 줄 편집기) */
  renderInput?: (a: { describedBy: string; invalid: boolean }) => React.ReactNode;
}) {
  const def = STORY_TEXT_FIELDS[name];
  const hint = HINTS[name];
  const inputId = `${idPrefix}-${name}`;
  const counterId = `${inputId}-count`;
  const hintId = `${inputId}-hint`;
  const errorId = `${inputId}-error`;
  const warningId = `${inputId}-warning`;
  const describedBy = [
    hint?.hint ? hintId : null,
    counterId,
    error ? errorId : null,
    warning ? warningId : null,
  ]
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
        <Label htmlFor={renderInput ? undefined : inputId}>
          {label ?? def.label}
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
      {renderInput ? (
        renderInput({ describedBy, invalid: Boolean(error || status.over) })
      ) : def.multiline ? (
        <Textarea
          {...common}
          rows={name === "worldSetting" ? 6 : 3}
          className="max-h-[50vh]"
          onChange={(e) => onChange(e.target.value)}
        />
      ) : (
        <Input {...common} onChange={(e) => onChange(e.target.value)} />
      )}
      {warning && (
        <p
          id={warningId}
          role="status"
          className="rounded-md border border-amber-500/40 bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950/30 dark:text-amber-200"
        >
          {warning}
        </p>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
