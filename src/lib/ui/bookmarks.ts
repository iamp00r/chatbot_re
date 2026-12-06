/** 책갈피 목록(메시지 seq) 다루기 — 저장 형식은 오름차순 정수 배열 JSON. */

/** 방마다 이 개수까지(가득 차면 새로 달지 못한다) */
export const MAX_BOOKMARKS = 50;

export function parseBookmarks(raw: string | null): number[] {
  if (!raw) return [];
  try {
    const value: unknown = JSON.parse(raw);
    if (!Array.isArray(value)) return [];
    const seqs = value.filter((v): v is number => Number.isInteger(v) && v >= 0);
    return [...new Set(seqs)].sort((a, b) => a - b).slice(0, MAX_BOOKMARKS);
  } catch {
    return [];
  }
}

/** 있으면 빼고, 없으면 넣는다(가득 찼으면 그대로) */
export function toggleBookmark(list: number[], seq: number): number[] {
  if (list.includes(seq)) return list.filter((s) => s !== seq);
  if (list.length >= MAX_BOOKMARKS) return list;
  return [...list, seq].sort((a, b) => a - b);
}

/** 책갈피 목록에 보일 한 줄(앞부분만) */
export function bookmarkExcerpt(text: string, max = 40): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const chars = [...flat];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : flat;
}
