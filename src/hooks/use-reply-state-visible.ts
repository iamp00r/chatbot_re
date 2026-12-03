"use client";

import { useCallback, useSyncExternalStore } from "react";

/**
 * 상태창 보이기·숨기기(M2-19). 이 브라우저에 한 번 정하면 모든 방에 같게(localStorage).
 * 채팅 머리의 ⋮ 메뉴(RoomMenu)와 대화 목록(RoomChat)이 서로 다른 컴포넌트라, 바꾸면 이벤트로 함께 알린다.
 * 처음에는 보인다(사용자 결정).
 */
const KEY = "loom:reply-state-hidden";
const EVENT = "loom:reply-state-visibility";

function subscribe(onChange: () => void) {
  window.addEventListener(EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function read(): boolean {
  try {
    return window.localStorage.getItem(KEY) !== "1";
  } catch {
    return true;
  }
}

export function useReplyStateVisible(): [boolean, (visible: boolean) => void] {
  // 서버 렌더에서는 보이는 쪽(처음 값)
  const visible = useSyncExternalStore(subscribe, read, () => true);
  const set = useCallback((next: boolean) => {
    try {
      if (next) window.localStorage.removeItem(KEY);
      else window.localStorage.setItem(KEY, "1");
    } catch {
      // 저장소를 못 쓰면(사생활 보호 모드 등) 이번 화면에서만 바뀌지 않는다
    }
    window.dispatchEvent(new Event(EVENT));
  }, []);
  return [visible, set];
}
