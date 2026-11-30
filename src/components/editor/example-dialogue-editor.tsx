"use client";

import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import type { DialogueLine, DialogueRole } from "@/lib/characters/example-dialogue";

const PLACEHOLDERS: Record<DialogueRole, string> = {
  user: "내가 하는 말이나 행동",
  char: '캐릭터의 대사. 행동은 *별표*로. 예: *찻잔을 내려놓으며* "오늘도 오셨네요…?"',
  narrator: "상황 설명. 예: 창밖으로 비가 굵어진다.",
};

type Props = {
  idPrefix: string;
  lines: DialogueLine[];
  /** 캐릭터 줄 이름표에 쓴다(비어 있으면 "캐릭터") */
  characterName: string;
  invalid?: boolean;
  describedBy?: string;
  onChange: (lines: DialogueLine[]) => void;
};

/** 예시 대화를 한 줄씩 [나 / 캐릭터 / 내레이션]을 골라 입력한다. */
export function ExampleDialogueEditor({
  idPrefix,
  lines,
  characterName,
  invalid,
  describedBy,
  onChange,
}: Props) {
  const roleLabel: Record<DialogueRole, string> = {
    user: "나",
    char: characterName.trim() || "캐릭터",
    narrator: "내레이션",
  };

  function set(i: number, patch: Partial<DialogueLine>) {
    onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function add(role: DialogueRole) {
    onChange([...lines, { role, text: "" }]);
    // 새 줄에 바로 입력할 수 있게
    requestAnimationFrame(() =>
      document.getElementById(`${idPrefix}-line-${lines.length}`)?.focus(),
    );
  }

  return (
    <div className="flex flex-col gap-2" aria-describedby={describedBy}>
      <ol className="flex flex-col gap-2">
        {lines.map((line, i) => (
          <li key={i} className="flex items-start gap-2">
            <select
              aria-label={`${i + 1}번째 줄 말하는 쪽`}
              value={line.role}
              onChange={(e) => set(i, { role: e.target.value as DialogueRole })}
              className="h-9 w-24 shrink-0 truncate rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {(Object.keys(roleLabel) as DialogueRole[]).map((r) => (
                <option key={r} value={r}>
                  {roleLabel[r]}
                </option>
              ))}
            </select>
            <Textarea
              id={`${idPrefix}-line-${i}`}
              aria-label={`${i + 1}번째 줄 내용`}
              aria-invalid={invalid ? true : undefined}
              rows={1}
              value={line.text}
              placeholder={PLACEHOLDERS[line.role]}
              onChange={(e) => set(i, { text: e.target.value })}
              className={line.role === "narrator" ? "max-h-60 min-h-9 italic" : "max-h-60 min-h-9"}
            />
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label={`${i + 1}번째 줄 지우기`}
              onClick={() => onChange(lines.filter((_, j) => j !== i))}
            >
              <XIcon />
            </Button>
          </li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        {(Object.keys(roleLabel) as DialogueRole[]).map((r) => (
          <Button key={r} type="button" variant="outline" size="sm" onClick={() => add(r)}>
            + {roleLabel[r]}
          </Button>
        ))}
      </div>
    </div>
  );
}
