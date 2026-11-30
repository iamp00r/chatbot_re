"use client";

import Link from "next/link";
import { useActionState, useId } from "react";

import { startRoom, type StartRoomState } from "@/app/rooms/actions";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";

const initialState: StartRoomState = { error: null };

type Props = {
  storyId: string;
  personas: { id: string; name: string; isDefault: boolean }[];
  /** 미리 골라 둘 페르소나(pickDefaultPersona) */
  defaultPersonaId: string | null;
  nickname: string;
};

/** 작품 상세의 "대화 시작": 페르소나를 고르고(기본이 미리 선택됨) 채팅방을 만든다. */
export function StartRoomForm({ storyId, personas, defaultPersonaId, nickname }: Props) {
  const [state, formAction, pending] = useActionState(startRoom, initialState);
  const uid = useId();

  return (
    <form action={formAction} className="flex flex-col gap-3 rounded-lg border p-4">
      <input type="hidden" name="storyId" value={storyId} />
      {personas.length > 0 ? (
        <div className="flex flex-col gap-2">
          <Label htmlFor={`${uid}-persona`}>나의 페르소나</Label>
          <select
            id={`${uid}-persona`}
            name="personaId"
            defaultValue={defaultPersonaId ?? undefined}
            className="h-9 rounded-md border bg-transparent px-3 text-sm shadow-xs"
          >
            {personas.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
                {p.isDefault ? " (기본)" : ""}
              </option>
            ))}
          </select>
        </div>
      ) : (
        <p className="text-sm text-muted-foreground">
          페르소나가 없어 닉네임(<span className="font-medium">{nickname}</span>)으로 대화해요.{" "}
          <Link href="/personas/new" className="underline">
            페르소나 만들기
          </Link>
        </p>
      )}
      {state.error && (
        <p role="alert" className="text-sm text-destructive">
          {state.error}
        </p>
      )}
      <Button type="submit" disabled={pending} className="self-start">
        {pending ? "시작하는 중…" : "대화 시작"}
      </Button>
    </form>
  );
}
