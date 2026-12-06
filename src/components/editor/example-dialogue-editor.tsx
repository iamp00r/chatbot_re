"use client";

import { XIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import {
  charIndexOf,
  type DialogueLine,
  type DialogueRole,
} from "@/lib/characters/example-dialogue";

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
  /**
   * 작품 인트로(M3-1): 등장 캐릭터 이름(순서대로). 2명 이상이면 줄마다 어느 캐릭터인지 고른다
   * (`{{char}}`·`{{char2}}`…). 빼면 캐릭터 한 명(예시 대화).
   */
  characterNames?: string[];
  invalid?: boolean;
  describedBy?: string;
  onChange: (lines: DialogueLine[]) => void;
};

/** 예시 대화를 한 줄씩 [나 / 캐릭터 / 내레이션]을 골라 입력한다. */
export function ExampleDialogueEditor({
  idPrefix,
  lines,
  characterName,
  characterNames,
  invalid,
  describedBy,
  onChange,
}: Props) {
  // 고를 수 있는 "말하는 쪽": 나 / 캐릭터(여럿이면 각자) / 내레이션. value는 저장 머리표와 같은 모양
  const names =
    characterNames && characterNames.length > 1
      ? characterNames.map((n, i) => n.trim() || `캐릭터 ${i + 1}`)
      : [characterName.trim() || "캐릭터"];
  const options: { value: string; label: string; line: Omit<DialogueLine, "text"> }[] = [
    { value: "user", label: "나", line: { role: "user" } },
    ...names.map((label, i) => ({
      value: i === 0 ? "char" : `char${i + 1}`,
      label,
      line: i === 0 ? { role: "char" as const } : { role: "char" as const, char: i + 1 },
    })),
    { value: "narrator", label: "내레이션", line: { role: "narrator" } },
  ];
  function valueOf(l: DialogueLine): string {
    const idx = charIndexOf(l);
    if (idx === null) return l.role;
    // 캐릭터가 빠져 범위 밖이 된 줄은 첫 캐릭터로 보인다(저장할 때 폼이 정리한다)
    return idx === 0 || idx >= names.length ? "char" : `char${idx + 1}`;
  }

  function set(i: number, patch: Partial<DialogueLine>) {
    onChange(lines.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  }

  function setSpeaker(i: number, value: string) {
    const o = options.find((x) => x.value === value);
    if (!o) return;
    onChange(lines.map((l, j) => (j === i ? { ...o.line, text: l.text } : l)));
  }

  function add(line: Omit<DialogueLine, "text">) {
    onChange([...lines, { ...line, text: "" }]);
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
              value={valueOf(line)}
              onChange={(e) => setSpeaker(i, e.target.value)}
              className="h-9 w-24 shrink-0 truncate rounded-md border border-input bg-transparent px-2 text-sm shadow-xs outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              {options.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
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
        {options.map((o) => (
          <Button
            key={o.value}
            type="button"
            variant="outline"
            size="sm"
            onClick={() => add(o.line)}
          >
            + {o.label}
          </Button>
        ))}
      </div>
    </div>
  );
}
