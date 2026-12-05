"use client";

import { UsersIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

import { ChatAvatar } from "./chat-avatar";

export type CastBarCharacter = {
  id: string;
  name: string;
  avatarUrl: string | null;
  inScene: boolean;
};

/** 이어 말하기 횟수 고르기(M3-3). DB check와 같은 범위 */
export const AUTO_CONTINUE_CHOICES = [0, 1, 2, 3] as const;

/**
 * 다인캐 입력칸 위 참여자 줄 (M3 묶음 A). 등장 캐릭터가 2명 이상일 때만 보인다.
 * - 아바타 누르기(M3-2): 다음에 말할 캐릭터를 고른다(다시 누르면 취소). 자리에 없는 캐릭터는 고를 수 없다.
 *   고른 채로 보내면 그 캐릭터가 답하고, 입력칸이 비어 있으면 "이어 말하기"로 그 캐릭터만 말하게 할 수 있다.
 * - 장면(M3-4)·이어 말하기 횟수(M3-3)는 오른쪽 메뉴에서. 장면에서 뺀 캐릭터는 흐리게 보이고 화자로 뽑히지 않는다.
 */
export function CastBar({
  characters,
  nextSpeakerId,
  onPick,
  onToggleScene,
  autoContinue,
  onAutoContinue,
  disabled,
}: {
  characters: CastBarCharacter[];
  nextSpeakerId: string | null;
  onPick: (id: string | null) => void;
  onToggleScene: (id: string, inScene: boolean) => void;
  autoContinue: number;
  onAutoContinue: (n: number) => void;
  disabled?: boolean;
}) {
  const inSceneCount = characters.filter((c) => c.inScene).length;
  return (
    <div className="flex items-center gap-2" data-testid="cast-bar">
      <span className="shrink-0 text-xs text-muted-foreground">다음 화자</span>
      <ul className="flex min-w-0 flex-1 gap-1 overflow-x-auto" aria-label="다음 화자 고르기">
        {characters.map((c) => {
          const picked = nextSpeakerId === c.id;
          return (
            <li key={c.id}>
              <button
                type="button"
                aria-pressed={picked}
                disabled={disabled || !c.inScene}
                title={c.inScene ? `${c.name}이(가) 다음에 말하게` : `${c.name}: 자리에 없음`}
                onClick={() => onPick(picked ? null : c.id)}
                className={cn(
                  "flex items-center gap-1.5 rounded-full border py-0.5 pr-2.5 pl-0.5 text-sm whitespace-nowrap hover:bg-accent disabled:cursor-not-allowed",
                  picked && "border-primary bg-primary text-primary-foreground hover:bg-primary/90",
                  !c.inScene && "opacity-40",
                )}
              >
                <ChatAvatar url={c.avatarUrl} name={c.name} className="size-6 text-xs" />
                {c.name}
                {!c.inScene && <span className="text-xs">(자리 비움)</span>}
              </button>
            </li>
          );
        })}
      </ul>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="shrink-0 gap-1 text-xs"
            disabled={disabled}
          >
            <UsersIcon />
            장면
            {autoContinue > 0 && (
              <span className="text-muted-foreground tabular-nums">· 이어 {autoContinue}</span>
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuLabel>장면에 있는 캐릭터</DropdownMenuLabel>
          {characters.map((c) => (
            <DropdownMenuCheckboxItem
              key={c.id}
              checked={c.inScene}
              // 마지막 한 명은 뺄 수 없다(DB도 막는다)
              disabled={c.inScene && inSceneCount <= 1}
              onSelect={(e) => e.preventDefault()}
              onCheckedChange={(v) => onToggleScene(c.id, v === true)}
            >
              {c.name}
            </DropdownMenuCheckboxItem>
          ))}
          <DropdownMenuSeparator />
          <DropdownMenuLabel>내 말 뒤에 이어 말하기</DropdownMenuLabel>
          <DropdownMenuRadioGroup
            value={String(autoContinue)}
            onValueChange={(v) => onAutoContinue(Number(v))}
          >
            {AUTO_CONTINUE_CHOICES.map((n) => (
              <DropdownMenuRadioItem key={n} value={String(n)}>
                {n === 0 ? "안 함" : `${n}번`}
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
          <p className="px-2 pt-1 pb-1.5 text-xs text-muted-foreground">
            답 뒤에 다른 캐릭터가 차례로 끼어들어요. 같은 캐릭터가 연달아 말하지 않아요.
          </p>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
