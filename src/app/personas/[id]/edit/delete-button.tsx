"use client";

import { useTransition } from "react";

import { deletePersona } from "@/app/personas/actions";
import { Button } from "@/components/ui/button";

export function DeletePersonaButton({ id, name }: { id: string; name: string }) {
  const [pending, startTransition] = useTransition();

  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      className="self-start"
      disabled={pending}
      onClick={() => {
        if (!window.confirm(`'${name}' 페르소나를 지울까요? 되돌릴 수 없어요.`)) return;
        const fd = new FormData();
        fd.set("id", id);
        startTransition(() => deletePersona(fd));
      }}
    >
      {pending ? "지우는 중…" : "지우기"}
    </Button>
  );
}
