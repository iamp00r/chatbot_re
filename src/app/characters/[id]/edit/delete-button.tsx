"use client";

import { useTransition } from "react";

import { deleteCharacter } from "@/app/characters/actions";
import { Button } from "@/components/ui/button";

export function DeleteCharacterButton({ id, name }: { id: string; name: string }) {
  const [pending, startTransition] = useTransition();

  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      className="self-start"
      disabled={pending}
      onClick={() => {
        if (!window.confirm(`'${name}' 캐릭터를 지울까요? 되돌릴 수 없어요.`)) return;
        const fd = new FormData();
        fd.set("id", id);
        startTransition(() => deleteCharacter(fd));
      }}
    >
      {pending ? "지우는 중…" : "지우기"}
    </Button>
  );
}
