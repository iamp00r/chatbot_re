"use client";

import { useState, useTransition } from "react";

import { createComparison } from "@/app/compare/actions";
import { Button } from "@/components/ui/button";

export function NewComparisonButton({ disabled }: { disabled?: boolean }) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  return (
    <div className="flex flex-col gap-2">
      <Button
        className="self-start"
        disabled={disabled || pending}
        onClick={() =>
          startTransition(async () => {
            const result = await createComparison();
            if (result?.error) setError(result.error);
          })
        }
      >
        {pending ? "준비 중…" : "새 비교 시작"}
      </Button>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </div>
  );
}
