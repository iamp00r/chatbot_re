"use client";

import { useTransition } from "react";

import { deleteStory } from "@/app/stories/actions";
import { Button } from "@/components/ui/button";

export function DeleteStoryButton({ id, title }: { id: string; title: string }) {
  const [pending, startTransition] = useTransition();

  return (
    <Button
      type="button"
      variant="destructive"
      size="sm"
      className="self-start"
      disabled={pending}
      onClick={() => {
        if (!window.confirm(`'${title}' 작품을 지울까요? 되돌릴 수 없어요.`)) return;
        const fd = new FormData();
        fd.set("id", id);
        startTransition(() => deleteStory(fd));
      }}
    >
      {pending ? "지우는 중…" : "지우기"}
    </Button>
  );
}
