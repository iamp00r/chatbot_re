"use client";

import { useEffect, useRef } from "react";

export const LEAVE_MESSAGE = "이 페이지를 나가면 저장하지 않은 수정 사항이 사라져요. 나갈까요?";

/** Navigation API(브라우저 뒤로·앞으로 가기를 취소할 수 있는 유일한 방법). 없는 브라우저도 있어 직접 타입을 둔다. */
type NavigateEventLike = Event & { navigationType: string; cancelable: boolean };
type NavigationLike = {
  addEventListener(type: "navigate", listener: (e: NavigateEventLike) => void): void;
  removeEventListener(type: "navigate", listener: (e: NavigateEventLike) => void): void;
};

/**
 * 저장하지 않은 수정이 있을 때(dirty) 페이지를 떠나려 하면 확인 창을 띄운다.
 * - 같은 사이트 안 링크 클릭(next/link 포함): 캡처 단계에서 먼저 가로채 취소한다.
 * - 브라우저 뒤로·앞으로 가기: Navigation API `navigate` 이벤트(traverse)를 취소한다. 지원하지 않는 브라우저는 막지 못한다.
 * - 새로고침·탭 닫기·외부 주소: `beforeunload`(문구는 브라우저 기본 문구).
 * Next.js의 Activity가 화면을 숨기면 effect가 정리되므로, 숨겨진 화면은 더 이상 막지 않는다.
 */
export function useLeaveGuard(dirty: boolean, message: string = LEAVE_MESSAGE) {
  const dirtyRef = useRef(dirty);
  useEffect(() => {
    dirtyRef.current = dirty;
  }, [dirty]);

  useEffect(() => {
    function onBeforeUnload(e: BeforeUnloadEvent) {
      if (!dirtyRef.current) return;
      e.preventDefault();
      e.returnValue = ""; // 옛 브라우저용
    }

    function onClick(e: MouseEvent) {
      if (!dirtyRef.current || e.defaultPrevented || e.button !== 0) return;
      if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return; // 새 탭으로 열기
      const anchor = (e.target as Element | null)?.closest?.("a[href]");
      if (!(anchor instanceof HTMLAnchorElement)) return;
      if ((anchor.target && anchor.target !== "_self") || anchor.hasAttribute("download")) return;
      const url = new URL(anchor.href, window.location.href);
      if (url.origin !== window.location.origin) return; // 외부 주소는 beforeunload가 맡는다
      if (url.pathname === window.location.pathname && url.search === window.location.search) {
        return; // 같은 화면 안(#해시) 이동
      }
      if (!window.confirm(message)) {
        e.preventDefault();
        e.stopPropagation(); // next/link가 이동하지 않게
      }
    }

    function onNavigate(e: NavigateEventLike) {
      if (!dirtyRef.current || e.navigationType !== "traverse" || !e.cancelable) return;
      if (!window.confirm(message)) e.preventDefault();
    }

    const navigation = (window as unknown as { navigation?: NavigationLike }).navigation;
    window.addEventListener("beforeunload", onBeforeUnload);
    window.addEventListener("click", onClick, true);
    navigation?.addEventListener("navigate", onNavigate);
    return () => {
      window.removeEventListener("beforeunload", onBeforeUnload);
      window.removeEventListener("click", onClick, true);
      navigation?.removeEventListener("navigate", onNavigate);
    };
  }, [message]);
}
