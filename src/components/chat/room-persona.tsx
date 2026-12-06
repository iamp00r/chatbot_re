"use client";

import { ChevronDownIcon, PencilIcon, PlusIcon } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { setRoomPersona } from "@/app/rooms/actions";
import { PersonaForm } from "@/components/editor/persona-form";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { cn } from "@/lib/utils";

import { ChatAvatar } from "./chat-avatar";

export type RoomPersonaOption = {
  id: string;
  name: string;
  description: string | null;
  isDefault: boolean;
  /** 목록에 그릴 사진(우리 버킷 주소만, 아니면 null) */
  avatarUrl: string | null;
  /** 수정 폼에 넘길 원래 사진 주소 */
  rawAvatarUrl: string | null;
  updatedAt: string;
};

type View = { kind: "list" } | { kind: "edit"; id: string } | { kind: "new" };

/**
 * 채팅방 안에서 페르소나 고르기·수정·새로 만들기(M1-5에서 미룬 것). 채팅 머리의 "나: …"를 누르면 열린다.
 * - 고르기: 방의 persona_id를 바꾸고 화면을 새로 읽는다. 다음 답부터 프롬프트의 사용자 페르소나가 바뀐다.
 * - 수정·새로 만들기: 페르소나 화면과 같은 폼(PersonaForm)을 대화 상자 안에서 쓴다. 새로 만들면 바로 이 방에 고른다.
 */
export function RoomPersonaPicker({
  roomId,
  personaId,
  myName,
  nickname,
  personas,
}: {
  roomId: string;
  /** 지금 이 방의 페르소나(없으면 null = 닉네임) */
  personaId: string | null;
  /** 지금 보이는 내 이름 */
  myName: string;
  nickname: string;
  personas: RoomPersonaOption[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>({ kind: "list" });
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  const pick = (id: string | null, close = true) => {
    setError(null);
    startTransition(async () => {
      if (id !== personaId) {
        const result = await setRoomPersona(roomId, id);
        if (!result.ok) {
          setError(result.error);
          setView({ kind: "list" });
          return;
        }
      }
      router.refresh();
      if (close) setOpen(false);
      setView({ kind: "list" });
    });
  };

  const editing = view.kind === "edit" ? personas.find((p) => p.id === view.id) : undefined;

  return (
    <>
      <button
        type="button"
        className="inline-flex items-center gap-0.5 rounded-sm underline-offset-2 hover:text-foreground hover:underline"
        title="이 방의 페르소나 바꾸기·수정"
        onClick={() => {
          setError(null);
          setView({ kind: "list" });
          setOpen(true);
        }}
      >
        나: {myName}
        <ChevronDownIcon aria-hidden className="size-3.5" />
      </button>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent className="max-h-[85dvh] overflow-y-auto">
          {view.kind === "list" ? (
            <>
              <DialogHeader>
                <DialogTitle>이 방의 페르소나</DialogTitle>
                <DialogDescription>
                  바꾸면 다음 답부터 캐릭터가 새 페르소나로 알아요. 이미 오간 대화는 그대로예요.
                </DialogDescription>
              </DialogHeader>
              <ul className="flex flex-col gap-2" aria-label="내 페르소나">
                {personas.map((p) => {
                  const current = p.id === personaId;
                  return (
                    <li
                      key={p.id}
                      className={cn(
                        "flex items-center gap-3 rounded-lg border p-3",
                        current && "border-primary",
                      )}
                    >
                      <ChatAvatar url={p.avatarUrl} name={p.name} />
                      <div className="flex min-w-0 flex-1 flex-col">
                        <span className="truncate font-medium">
                          {p.name}
                          {p.isDefault && (
                            <span className="ml-1.5 text-xs font-normal text-muted-foreground">
                              기본
                            </span>
                          )}
                        </span>
                        {p.description && (
                          <span className="line-clamp-2 text-xs text-muted-foreground">
                            {p.description}
                          </span>
                        )}
                      </div>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-8 shrink-0 text-muted-foreground"
                        aria-label={`${p.name} 수정`}
                        disabled={pending}
                        onClick={() => setView({ kind: "edit", id: p.id })}
                      >
                        <PencilIcon />
                      </Button>
                      <Button
                        type="button"
                        size="sm"
                        variant={current ? "secondary" : "default"}
                        disabled={pending || current}
                        aria-label={current ? `${p.name}: 지금 페르소나` : `${p.name} 고르기`}
                        onClick={() => pick(p.id)}
                      >
                        {current ? "지금" : "고르기"}
                      </Button>
                    </li>
                  );
                })}
                <li
                  className={cn(
                    "flex items-center gap-3 rounded-lg border border-dashed p-3",
                    personaId === null && "border-primary",
                  )}
                >
                  <div className="flex min-w-0 flex-1 flex-col">
                    <span className="font-medium">페르소나 없이</span>
                    <span className="text-xs text-muted-foreground">
                      닉네임({nickname})으로 대화
                    </span>
                  </div>
                  <Button
                    type="button"
                    size="sm"
                    variant={personaId === null ? "secondary" : "outline"}
                    disabled={pending || personaId === null}
                    aria-label={personaId === null ? "페르소나 없이: 지금" : "페르소나 없이 고르기"}
                    onClick={() => pick(null)}
                  >
                    {personaId === null ? "지금" : "고르기"}
                  </Button>
                </li>
              </ul>
              {error && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Button
                type="button"
                variant="outline"
                className="self-start"
                disabled={pending}
                onClick={() => setView({ kind: "new" })}
              >
                <PlusIcon />새 페르소나 만들기
              </Button>
            </>
          ) : (
            <>
              <DialogHeader>
                <button
                  type="button"
                  className="self-start text-sm text-muted-foreground hover:underline"
                  onClick={() => setView({ kind: "list" })}
                >
                  ← 페르소나 목록
                </button>
                <DialogTitle>{editing ? "페르소나 수정" : "새 페르소나"}</DialogTitle>
                <DialogDescription>
                  {editing
                    ? "고친 내용은 이 페르소나를 쓰는 모든 방에서 다음 답부터 반영돼요."
                    : "만들면 이 방의 페르소나로 바로 골라요."}
                </DialogDescription>
              </DialogHeader>
              <PersonaForm
                // id로만 구분한다: 저장하면 서버가 다시 그려 updatedAt이 바뀌는데, 그걸 key에 넣으면 폼이 새로 만들어져
                // "저장됨" 결과(onSaved)를 받기 전에 사라진다
                key={editing?.id ?? "new"}
                personaId={editing?.id}
                initial={
                  editing
                    ? { name: editing.name, description: editing.description ?? "" }
                    : undefined
                }
                initialAvatarUrl={editing?.rawAvatarUrl ?? null}
                alreadyDefault={editing?.isDefault ?? false}
                isFirst={!editing && personas.length === 0}
                onSaved={(id) => {
                  if (editing) {
                    router.refresh();
                    setView({ kind: "list" });
                  } else {
                    pick(id);
                  }
                }}
              />
            </>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
