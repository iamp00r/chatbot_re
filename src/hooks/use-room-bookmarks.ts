"use client";

import { useCallback, useSyncExternalStore } from "react";

import { parseBookmarks, toggleBookmark } from "@/lib/ui/bookmarks";

/**
 * 채팅방 책갈피. 메시지 seq 목록을 이 브라우저에 방마다 저장한다(localStorage `loom:bookmarks:<방 id>`).
 * DB에 두지 않은 이유: 다른 기기와 맞출 필요가 아직 없고, 되돌리기 쉬운 가벼운 기능이라(필요해지면 테이블로 옮긴다).
 * seq로 저장하므로 다시 생성으로 다른 답을 골라도 책갈피는 그 자리에 남는다. 되감기로 사라진 seq는 목록에서 보이지 않는다.
 */
const EVENT = "loom:bookmarks-change";
const EMPTY: number[] = [];

const keyOf = (roomId: string) => `loom:bookmarks:${roomId}`;

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

// useSyncExternalStore는 같은 값이면 같은 참조를 돌려받아야 한다 → 원문 문자열로 캐시
let cache: { raw: string | null; value: number[] } = { raw: null, value: EMPTY };

function readRaw(roomId: string): string | null {
  try {
    return window.localStorage.getItem(keyOf(roomId));
  } catch {
    return null;
  }
}

export function useRoomBookmarks(roomId: string) {
  const getSnapshot = useCallback(() => {
    const raw = readRaw(roomId);
    if (raw === null) return EMPTY;
    if (raw !== cache.raw) cache = { raw, value: parseBookmarks(raw) };
    return cache.value;
  }, [roomId]);
  const bookmarks = useSyncExternalStore(subscribe, getSnapshot, () => EMPTY);

  const write = useCallback(
    (next: number[]) => {
      try {
        if (next.length === 0) window.localStorage.removeItem(keyOf(roomId));
        else window.localStorage.setItem(keyOf(roomId), JSON.stringify(next));
      } catch {
        // 저장소를 못 쓰면(사생활 보호 모드 등) 책갈피를 남기지 못한다
      }
      window.dispatchEvent(new Event(EVENT));
    },
    [roomId],
  );

  const toggle = useCallback(
    (seq: number) => write(toggleBookmark(parseBookmarks(readRaw(roomId)), seq)),
    [roomId, write],
  );
  const clear = useCallback(() => write([]), [write]);

  return { bookmarks, toggle, clear };
}
