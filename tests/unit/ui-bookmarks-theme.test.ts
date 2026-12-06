import { describe, expect, it } from "vitest";

import { bookmarkExcerpt, MAX_BOOKMARKS, parseBookmarks, toggleBookmark } from "@/lib/ui/bookmarks";
import { isDark, parseTheme, THEME_INIT_SCRIPT, THEME_KEY } from "@/lib/ui/theme";

describe("책갈피", () => {
  it("저장 값을 읽을 때 정수만, 중복 없이, 오름차순으로", () => {
    expect(parseBookmarks('[5, 2, 2, -1, 1.5, "x", 9]')).toEqual([2, 5, 9]);
  });

  it("깨진 값·비어 있음은 빈 목록", () => {
    expect(parseBookmarks(null)).toEqual([]);
    expect(parseBookmarks("{")).toEqual([]);
    expect(parseBookmarks('{"a":1}')).toEqual([]);
  });

  it("있으면 빼고 없으면 순서대로 넣는다", () => {
    expect(toggleBookmark([1, 7], 4)).toEqual([1, 4, 7]);
    expect(toggleBookmark([1, 4, 7], 4)).toEqual([1, 7]);
  });

  it("가득 차면 새로 달지 않지만 빼기는 된다", () => {
    const full = Array.from({ length: MAX_BOOKMARKS }, (_, i) => i);
    expect(toggleBookmark(full, 999)).toBe(full);
    expect(toggleBookmark(full, 0)).toHaveLength(MAX_BOOKMARKS - 1);
  });

  it("목록 한 줄은 공백을 접고 글자 수로 자른다(한글·이모지 안전)", () => {
    expect(bookmarkExcerpt("  안녕\n\n하세요  ")).toBe("안녕 하세요");
    expect(bookmarkExcerpt("가나다라마", 3)).toBe("가나다…");
    expect(bookmarkExcerpt("😀😀😀😀", 2)).toBe("😀😀…");
  });
});

describe("다크 모드", () => {
  it("저장 값은 light·dark 말고는 기기 설정", () => {
    expect(parseTheme("dark")).toBe("dark");
    expect(parseTheme("light")).toBe("light");
    expect(parseTheme(null)).toBe("system");
    expect(parseTheme("blue")).toBe("system");
  });

  it("기기 설정이면 기기를 따른다", () => {
    expect(isDark("system", true)).toBe(true);
    expect(isDark("system", false)).toBe(false);
    expect(isDark("light", true)).toBe(false);
    expect(isDark("dark", false)).toBe(true);
  });

  it("첫 화면 스크립트가 같은 저장 키를 읽는다", () => {
    expect(THEME_INIT_SCRIPT).toContain(JSON.stringify(THEME_KEY));
  });
});
