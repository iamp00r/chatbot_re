"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { clearFeedback, setLearnPreferences } from "@/app/preferences/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

/** "내 취향" 켜기/끄기와 기록 지우기(확인 창) */
export function PreferenceControls({ enabled, total }: { enabled: boolean; total: number }) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);

  const run = (fn: () => Promise<{ error: string | null }>, after?: () => void) =>
    startTransition(async () => {
      const r = await fn();
      setError(r.error);
      if (!r.error) {
        after?.();
        router.refresh();
      }
    });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-3">
        <span className="text-sm">
          취향 반영{" "}
          <span className="font-medium" data-testid="pref-state">
            {enabled ? "켜짐" : "꺼짐"}
          </span>
        </span>
        <Button
          size="sm"
          variant={enabled ? "secondary" : "default"}
          disabled={pending}
          onClick={() => run(() => setLearnPreferences(!enabled))}
        >
          {enabled ? "끄기" : "켜기"}
        </Button>
        <Button
          size="sm"
          variant="ghost"
          disabled={pending || total === 0}
          onClick={() => setConfirming(true)}
        >
          기록 지우기
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
      <Dialog open={confirming} onOpenChange={setConfirming}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>반응 기록을 모두 지울까요?</DialogTitle>
            <DialogDescription>
              기록 {total.toLocaleString("ko-KR")}개가 지워지고 취향이 기본값(800자 안팎, 평서체
              지문)으로 돌아가요. 되돌릴 수 없어요.
            </DialogDescription>
          </DialogHeader>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={() => setConfirming(false)}>
              취소
            </Button>
            <Button
              variant="destructive"
              disabled={pending}
              onClick={() => run(clearFeedback, () => setConfirming(false))}
            >
              지우기
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
