/**
 * 다크 모드(화면 테마). 이 브라우저에 저장한다(localStorage) — 계정에 저장하지 않는 가벼운 설정.
 * - "system": 기기 설정(prefers-color-scheme)을 따른다(처음 값)
 * - `<html>`에 `dark` 클래스를 붙이면 globals.css의 `.dark` 색이 쓰인다(shadcn 방식)
 */
export const THEME_KEY = "loom:theme";
export const THEME_EVENT = "loom:theme-change";

export type ThemeChoice = "light" | "dark" | "system";

export const THEME_CHOICES: { value: ThemeChoice; label: string }[] = [
  { value: "light", label: "라이트" },
  { value: "dark", label: "다크" },
  { value: "system", label: "기기 설정" },
];

export function parseTheme(raw: unknown): ThemeChoice {
  return raw === "light" || raw === "dark" ? raw : "system";
}

/** 고른 값 + 기기 설정 → 실제로 어두운 화면인지 */
export function isDark(choice: ThemeChoice, systemDark: boolean): boolean {
  return choice === "dark" || (choice === "system" && systemDark);
}

/**
 * 첫 그리기 전에 `<head>`에서 바로 실행하는 스크립트.
 * React가 붙기 전에 클래스를 정해야 밝은 화면이 잠깐 번쩍이지 않는다.
 */
export const THEME_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem(${JSON.stringify(
  THEME_KEY,
)});var d=t==="dark"||(t!=="light"&&window.matchMedia("(prefers-color-scheme: dark)").matches);var c=document.documentElement.classList;if(d)c.add("dark");else c.remove("dark");}catch(e){}})();`;
