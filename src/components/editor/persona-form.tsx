"use client";

import {
  useActionState,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  useTransition,
} from "react";

import { savePersona, type PersonaFormState } from "@/app/personas/actions";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { useLeaveGuard } from "@/hooks/use-leave-guard";
import {
  PERSONA_FIELD_KEYS,
  PERSONA_FIELDS,
  personaFieldStatus,
  personaRequiredMessage,
  type PersonaFieldErrors,
  type PersonaFieldKey,
} from "@/lib/personas/fields";
import { cn } from "@/lib/utils";

import { AvatarField, useAvatarField } from "./avatar-field";

const initialState: PersonaFormState = { error: null, fieldErrors: {} };

const HINTS: Record<PersonaFieldKey, { hint?: string; placeholder?: string }> = {
  name: {
    hint: "대화에서 캐릭터가 나를 부르는 이름이에요.",
    placeholder: "예: 하윤",
  },
  description: {
    hint: "선택. 캐릭터가 알아도 되는 나의 모습을 적어 주세요. AI에게 함께 보내요.",
    placeholder: "예: 스물다섯 살 대학원생. 키가 크고 안경을 쓴다. 말수가 적지만 다정하다.",
  },
};

type Props = {
  personaId?: string;
  initial?: { name: string; description: string };
  /** 사진(M1-6). 채팅 화면에서 내 메시지 옆에 보인다 */
  initialAvatarUrl?: string | null;
  /** 이미 기본이면 체크칸 대신 안내만 보인다(기본을 끄는 것은 다른 페르소나를 기본으로 골라서) */
  alreadyDefault?: boolean;
  /** 첫 페르소나는 자동으로 기본이 된다 */
  isFirst?: boolean;
  /**
   * 넘기면(채팅방 안 대화 상자) 저장 뒤 목록으로 옮겨 가지 않고 이것을 부른다(저장한 페르소나 id).
   * 대화 상자 안이라 아래 저장 줄을 붙여 두지 않는다.
   */
  onSaved?: (id: string) => void;
};

export function PersonaForm({
  personaId,
  initial,
  alreadyDefault = false,
  isFirst = false,
  initialAvatarUrl = null,
  onSaved,
}: Props) {
  const [state, formAction, saving] = useActionState(savePersona, initialState);
  // 저장 결과가 새로 오면 한 번만 알린다(대화 상자를 닫고 방을 새로 읽는다)
  const onSavedRef = useRef(onSaved);
  useEffect(() => {
    onSavedRef.current = onSaved;
  }, [onSaved]);
  useEffect(() => {
    if (state.savedId) onSavedRef.current?.(state.savedId);
  }, [state]);
  // 숨겨 둔 다른 화면의 폼과 id가 겹치지 않게 접두어를 붙인다(character-form과 같은 이유)
  const uid = useId();
  const [, startTransition] = useTransition();

  const [initialValues] = useState<Record<PersonaFieldKey, string>>(() => ({
    name: initial?.name ?? "",
    description: initial?.description ?? "",
  }));
  const [values, setValues] = useState(initialValues);
  const [makeDefault, setMakeDefault] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [editedSinceSubmit, setEditedSinceSubmit] = useState<Set<string>>(new Set());
  const [clientErrors, setClientErrors] = useState<PersonaFieldErrors>({});
  const avatar = useAvatarField(initialAvatarUrl, () =>
    setEditedSinceSubmit((s) => new Set(s).add("avatar")),
  );
  const resetAvatar = avatar.reset;

  const dirty =
    makeDefault || avatar.dirty || PERSONA_FIELD_KEYS.some((k) => values[k] !== initialValues[k]);
  useLeaveGuard(dirty);

  // 화면이 숨겨질 때(Activity) 저장하지 않은 입력을 처음 값으로 되돌린다
  useLayoutEffect(() => {
    return () => {
      setValues(initialValues);
      setMakeDefault(false);
      resetAvatar();
      setClientErrors({});
      setEditedSinceSubmit(new Set());
      setSubmitted(false);
    };
  }, [initialValues, resetAvatar]);

  const statuses = Object.fromEntries(
    PERSONA_FIELD_KEYS.map((k) => [k, personaFieldStatus(k, values[k])]),
  ) as Record<PersonaFieldKey, ReturnType<typeof personaFieldStatus>>;
  const anyOver = PERSONA_FIELD_KEYS.some((k) => statuses[k].over);

  function errorFor(key: PersonaFieldKey | "avatar"): string | undefined {
    if (clientErrors[key]) return clientErrors[key];
    if (!submitted || editedSinceSubmit.has(key)) return undefined;
    return state.fieldErrors[key];
  }

  function update(key: PersonaFieldKey, value: string) {
    setValues((v) => ({ ...v, [key]: value }));
    setEditedSinceSubmit((s) => new Set(s).add(key));
    setClientErrors((c) => {
      const next = { ...c };
      delete next[key];
      return next;
    });
  }

  function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const missing: PersonaFieldErrors = {};
    for (const k of PERSONA_FIELD_KEYS) {
      if (statuses[k].missing) missing[k] = personaRequiredMessage(k);
    }
    if (Object.keys(missing).length > 0 || anyOver) {
      setClientErrors((c) => ({ ...c, ...missing }));
      return;
    }
    const fd = new FormData();
    if (personaId) fd.set("id", personaId);
    for (const k of PERSONA_FIELD_KEYS) fd.set(k, values[k]);
    if (makeDefault) fd.set("isDefault", "1");
    if (onSaved) fd.set("stay", "1");
    avatar.appendTo(fd);
    setEditedSinceSubmit(new Set());
    setSubmitted(true);
    startTransition(() => formAction(fd));
  }

  const hasClientErrors = Object.keys(clientErrors).length > 0 || avatar.error !== null;

  return (
    <form onSubmit={onSubmit} noValidate className="flex flex-col gap-8">
      <div className="flex flex-col gap-2">
        <span className="text-sm font-medium">사진</span>
        <p className="text-xs text-muted-foreground">
          선택. 채팅에서 내 메시지 옆에 보여요. AI에게는 보내지 않아요.
        </p>
        <AvatarField
          id={`${uid}-avatar`}
          field={avatar}
          error={avatar.error ?? errorFor("avatar")}
        />
      </div>
      {PERSONA_FIELD_KEYS.map((key) => {
        const def = PERSONA_FIELDS[key];
        const hint = HINTS[key];
        const status = statuses[key];
        const error = errorFor(key);
        const inputId = `${uid}-${key}`;
        const describedBy = [
          hint.hint ? `${inputId}-hint` : null,
          `${inputId}-count`,
          error ? `${inputId}-error` : null,
        ]
          .filter(Boolean)
          .join(" ");
        const common = {
          id: inputId,
          name: key,
          value: values[key],
          placeholder: hint.placeholder,
          required: def.required,
          "aria-invalid": error || status.over ? true : undefined,
          "aria-describedby": describedBy,
        } as const;
        return (
          <div key={key} className="flex flex-col gap-2">
            <div className="flex items-baseline justify-between gap-4">
              <Label htmlFor={inputId}>
                {def.label}
                {def.required && (
                  <span aria-hidden className="-ml-1.5 text-destructive">
                    *
                  </span>
                )}
              </Label>
              <span
                id={`${inputId}-count`}
                className={cn(
                  "text-xs text-muted-foreground tabular-nums",
                  status.over && "font-medium text-destructive",
                )}
              >
                {status.count.toLocaleString()} / {status.max.toLocaleString()}자
                {status.over && ` (${(status.count - status.max).toLocaleString()}자 초과)`}
              </span>
            </div>
            {hint.hint && (
              <p id={`${inputId}-hint`} className="text-xs text-muted-foreground">
                {hint.hint}
              </p>
            )}
            {def.multiline ? (
              <Textarea
                {...common}
                rows={6}
                className="max-h-[50vh]"
                onChange={(e) => update(key, e.target.value)}
              />
            ) : (
              <Input {...common} onChange={(e) => update(key, e.target.value)} />
            )}
            {error && (
              <p id={`${inputId}-error`} role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
        );
      })}

      {alreadyDefault ? (
        <p className="text-sm text-muted-foreground">
          기본 페르소나예요. 새 채팅방을 만들면 이 페르소나로 시작해요.
        </p>
      ) : isFirst ? (
        <p className="text-sm text-muted-foreground">
          첫 페르소나는 기본 페르소나가 돼요. 새 채팅방을 만들면 이 페르소나로 시작해요.
        </p>
      ) : (
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            checked={makeDefault}
            onChange={(e) => setMakeDefault(e.target.checked)}
            className="size-4"
          />
          기본 페르소나로 정하기 (새 채팅방이 이 페르소나로 시작해요)
        </label>
      )}

      <div
        className={cn(
          "flex flex-col gap-2 border-t bg-background py-4",
          !onSaved && "sticky bottom-0",
        )}
      >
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
          {saving ? "저장 중…" : personaId ? "저장" : "만들기"}
        </Button>
      </div>
    </form>
  );
}
