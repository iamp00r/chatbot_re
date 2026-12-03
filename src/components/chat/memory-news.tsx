"use client";

import { BrainIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { getMemoryNews } from "@/app/rooms/memory-actions";
import { Button } from "@/components/ui/button";
import { memoryNewsText } from "@/lib/memory/view";

/** 답 뒤 확인 간격·횟수: 3초마다 최대 10번(30초). 추출은 Flash-Lite로 보통 몇 초 */
export const NEWS_POLL_MS = 3000;
export const NEWS_POLL_MAX = 10;

type Toast = { text: string; since: number } | null;

/**
 * 새 기억 알림(M2-10): 답이 끝나면(`trigger`가 바뀌면) 몇 초 간격으로 서버에 "새로 정리된 기억이 있나" 묻는다.
 * 추출은 답을 보낸 뒤 서버(after())에서 따로 돌아 화면이 바로 알 수 없기 때문이다.
 * 새 기록이 오면 "새 기억 N개 · 관계 M개 변경" 알림 → 누르면 기억 표에서 그 항목들을 강조(?since=).
 * 할 일(대기·진행 중인 추출)이 없고 3번 물어도 새 기록이 없으면 멈춘다 — 6메시지마다 정리라 대부분은 바로 멈춘다.
 */
export function useMemoryNews(roomId: string, initialSince: number) {
  const since = useRef(initialSince);
  const [toast, setToast] = useState<Toast>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const stop = () => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  };

  const check = useCallback(() => {
    stop();
    let tries = 0;
    // 이번 답 뒤로 쌓인 것 전부를 센다(여러 번 물어도 알림은 하나, 누르면 그 전부를 강조)
    const base = since.current;
    const tick = async () => {
      tries++;
      const r = await getMemoryNews(roomId, base).catch(() => ({ ok: false as const }));
      if (r.ok) {
        const text = memoryNewsText(r.news);
        since.current = Math.max(since.current, r.latestOpId);
        if (text) {
          setToast({ text, since: base });
          if (!r.pending) return;
        } else if (!r.pending && tries >= 3) return;
      }
      if (tries < NEWS_POLL_MAX) timer.current = setTimeout(tick, NEWS_POLL_MS);
    };
    timer.current = setTimeout(tick, NEWS_POLL_MS);
  }, [roomId]);

  useEffect(() => stop, []);
  return { toast, check, dismiss: () => setToast(null) };
}

export function MemoryNewsToast({
  roomId,
  toast,
  onDismiss,
}: {
  roomId: string;
  toast: Toast;
  onDismiss: () => void;
}) {
  if (!toast) return null;
  return (
    <div
      role="status"
      className="fixed inset-x-0 bottom-28 z-40 mx-auto flex w-fit max-w-[90vw] items-center gap-1 rounded-full border bg-background py-1 pr-1 pl-3 text-sm shadow-lg"
    >
      <BrainIcon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
      <Link
        href={`/rooms/${roomId}/memory?since=${toast.since}`}
        className="hover:underline"
        onClick={onDismiss}
      >
        {toast.text}
      </Link>
      <Button
        type="button"
        size="icon"
        variant="ghost"
        className="size-7"
        aria-label="알림 닫기"
        onClick={onDismiss}
      >
        <XIcon />
      </Button>
    </div>
  );
}
