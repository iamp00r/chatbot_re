"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";

/** 작품 주소를 클립보드에 복사한다. 주소는 지금 보고 있는 사이트(운영·미리보기) 기준. */
export function CopyLinkButton({ path }: { path: string }) {
  const [copied, setCopied] = useState<boolean | null>(null);

  return (
    <div className="flex items-center gap-2">
      <Button
        type="button"
        variant="outline"
        size="sm"
        onClick={async () => {
          try {
            await navigator.clipboard.writeText(new URL(path, window.location.origin).toString());
            setCopied(true);
          } catch {
            setCopied(false);
          }
        }}
      >
        링크 복사
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {copied === true && "복사했어요."}
        {copied === false && "복사하지 못했어요. 주소창의 주소를 직접 복사해 주세요."}
      </span>
    </div>
  );
}
