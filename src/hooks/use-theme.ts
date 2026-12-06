"use client";

import { useCallback, useEffect, useSyncExternalStore } from "react";

import { isDark, parseTheme, THEME_EVENT, THEME_KEY, type ThemeChoice } from "@/lib/ui/theme";

/**
 * 다크 모드 고르기. 홈·채팅 화면 등 여러 곳의 버튼이 같은 값을 보게 이벤트로 알린다(`use-reply-state-visible`과 같은 방식).
 * 첫 화면의 클래스는 layout의 `THEME_INIT_SCRIPT`가 정하고, 여기서는 바꿀 때와 기기 설정이 바뀔 때 다시 맞춘다.
 */
const MEDIA = "(prefers-color-scheme: dark)";

function subscribe(onChange: () => void) {
  window.addEventListener(THEME_EVENT, onChange);
  window.addEventListener("storage", onChange);
  return () => {
    window.removeEventListener(THEME_EVENT, onChange);
    window.removeEventListener("storage", onChange);
  };
}

function read(): ThemeChoice {
  try {
    return parseTheme(window.localStorage.getItem(THEME_KEY));
  } catch {
    return "system";
  }
}

function apply(choice: ThemeChoice) {
  const dark = isDark(choice, window.matchMedia(MEDIA).matches);
  document.documentElement.classList.toggle("dark", dark);
}

export function useTheme(): [ThemeChoice, (next: ThemeChoice) => void] {
  const choice = useSyncExternalStore(subscribe, read, () => "system" as const);

  // 고른 값이 바뀌면(다른 탭 포함) 클래스를 맞추고, "기기 설정"이면 기기 쪽 변화도 따른다
  useEffect(() => {
    apply(choice);
    if (choice !== "system") return;
    const media = window.matchMedia(MEDIA);
    const onChange = () => apply("system");
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [choice]);

  const set = useCallback((next: ThemeChoice) => {
    try {
      if (next === "system") window.localStorage.removeItem(THEME_KEY);
      else window.localStorage.setItem(THEME_KEY, next);
    } catch {
      // 저장소를 못 쓰면 이번 화면에서만 바뀐다
    }
    apply(next);
    window.dispatchEvent(new Event(THEME_EVENT));
  }, []);

  return [choice, set];
}
