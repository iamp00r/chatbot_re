"use client";

import { SparklesIcon } from "lucide-react";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { countChars } from "@/lib/characters/fields";
import { IDEA_MAX } from "@/lib/drafts/character";
import { cn } from "@/lib/utils";

type Props<T> = {
  idPrefix: string;
  title: string;
  hint: string;
  placeholder: string;
  /** 설명 없이도 만들 수 있는가(작품: 캐릭터만으로도 된다) */
  ideaOptional?: boolean;
  /** 지금 만들 수 없는 이유(예: 등장 캐릭터를 아직 안 골랐음). 있으면 버튼이 꺼지고 이 글이 보인다 */
  blockedReason?: string | null;
  run: (idea: string) => Promise<{ ok: true; values: T } | { ok: false; error: string }>;
  onApply: (values: T) => void;
};

/**
 * "AI로 초안 만들기"(M2.5-2·3). 설명을 보내 받은 값을 폼에 채운다. 저장은 폼의 저장 버튼으로 사용자가 한다.
 * 이미 적은 칸도 초안으로 바뀐다(안내 문구로 알린다). 결과가 마음에 안 들면 다시 누르면 된다.
 */
export function DraftPanel<T>({
  idPrefix,
  title,
  hint,
  placeholder,
  ideaOptional = false,
  blockedReason = null,
  run,
  onApply,
}: Props<T>) {
  const [idea, setIdea] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState(false);
  const [pending, startTransition] = useTransition();
  const count = countChars(idea.trim());
  const over = count > IDEA_MAX;
  const empty = !ideaOptional && count === 0;
  const inputId = `${idPrefix}-draft-idea`;

  function onClick() {
    setError(null);
    setDone(false);
    startTransition(async () => {
      const result = await run(idea);
      if (result.ok) {
        onApply(result.values);
        setDone(true);
      } else {
        setError(result.error);
      }
    });
  }

  return (
    <section
      aria-labelledby={`${inputId}-title`}
      className="flex flex-col gap-3 rounded-lg border border-dashed bg-muted/40 p-4"
    >
      <div className="flex items-center gap-2">
        <SparklesIcon aria-hidden className="size-4 text-muted-foreground" />
        <h2 id={`${inputId}-title`} className="font-semibold">
          {title}
        </h2>
      </div>
      <p className="text-xs text-muted-foreground">{hint}</p>
      <div className="flex items-baseline justify-between gap-4">
        <Label htmlFor={inputId} className="sr-only">
          {title} 설명
        </Label>
        <span
          className={cn(
            "ml-auto text-xs text-muted-foreground tabular-nums",
            over && "font-medium text-destructive",
          )}
        >
          {count.toLocaleString()} / {IDEA_MAX.toLocaleString()}자
        </span>
      </div>
      <Textarea
        id={inputId}
        rows={3}
        value={idea}
        placeholder={placeholder}
        aria-invalid={over ? true : undefined}
        onChange={(e) => setIdea(e.target.value)}
      />
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="secondary"
          size="sm"
          disabled={pending || over || empty || blockedReason !== null}
          onClick={onClick}
        >
          {pending ? "만드는 중…" : done ? "다시 만들기" : "AI로 초안 만들기"}
        </Button>
        {blockedReason ? (
          <span className="text-xs text-muted-foreground">{blockedReason}</span>
        ) : pending ? (
          <span role="status" className="text-xs text-muted-foreground">
            10~20초쯤 걸려요.
          </span>
        ) : done ? (
          <span role="status" className="text-xs text-muted-foreground">
            아래 칸에 채웠어요. 고친 뒤 저장하세요.
          </span>
        ) : null}
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </section>
  );
}
