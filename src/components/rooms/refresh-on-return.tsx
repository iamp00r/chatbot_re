"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

/**
 * 브라우저 뒤로·앞으로 가기로 돌아왔을 때 목록을 새로 읽는다(M1-11 검수 1).
 * Next.js 16은 뒤로·앞으로 가기에서 서버에 묻지 않는다. 떠난 화면을 React `<Activity>`로 숨겨 두었다가 다시 보이거나,
 * 브라우저 안 캐시에 남은 화면 데이터(RSC payload)로 다시 그린다 → 목록이 옛 내용이다.
 * 그래서 마지막 `popstate`(뒤로·앞으로 가기) 직후에 이 컴포넌트가 나타나면(숨김 해제든 새로 그리기든 Effect가 돈다)
 * `router.refresh()`로 서버 컴포넌트를 다시 받는다. 링크로 들어온 경우는 이미 새 데이터라 건너뛴다.
 */
let lastPopAt = 0;
if (typeof window !== "undefined") {
  // 캡처 단계: Next.js 라우터의 popstate 처리(화면 되살리기)보다 먼저 시각을 적는다
  window.addEventListener(
    "popstate",
    () => {
      lastPopAt = Date.now();
    },
    { capture: true },
  );
}

/** popstate 뒤 이 시간 안에 나타나면 "뒤로 가기로 돌아옴"으로 본다 */
const RETURN_WINDOW_MS = 3000;

export function RefreshOnReturn() {
  const router = useRouter();
  useEffect(() => {
    // 화면을 되살리는 렌더가 popstate 처리 안에서 동기로 끝날 수도 있어, 확인은 한 틱 뒤에
    const timer = setTimeout(() => {
      if (Date.now() - lastPopAt < RETURN_WINDOW_MS) router.refresh();
    }, 0);
    return () => clearTimeout(timer);
  }, [router]);
  return null;
}
