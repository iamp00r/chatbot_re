/**
 * 채팅방 이름 규칙(M1-11). 순수 함수라 테스트한다. DB도 같은 한도를 지킨다(`rooms_title_len`, 1~50자 또는 null).
 * - 앞뒤 공백을 지운다. 줄바꿈·탭은 공백 하나로.
 * - 비우면 null → 화면은 작품 제목을 쓴다("이름을 지우면 작품 제목으로").
 */
export const ROOM_TITLE_MAX = 50;

export type RoomTitleResult = { ok: true; title: string | null } | { ok: false; error: string };

export function normalizeRoomTitle(input: unknown): RoomTitleResult {
  if (input !== null && input !== undefined && typeof input !== "string") {
    return { ok: false, error: "잘못된 이름입니다." };
  }
  const title = (input ?? "").replace(/\s+/g, " ").trim();
  if (title === "") return { ok: true, title: null };
  if ([...title].length > ROOM_TITLE_MAX) {
    return { ok: false, error: `이름은 ${ROOM_TITLE_MAX}자까지 쓸 수 있어요.` };
  }
  return { ok: true, title };
}

/** 화면에 보일 방 이름: 정한 이름, 없으면 작품 제목 */
export function displayRoomTitle(title: string | null, storyTitle: string | null): string {
  return title ?? storyTitle ?? "채팅방";
}

/** 목록의 마지막 메시지 미리보기: 서술 기호(`*`)를 빼고 한 줄로 */
export function previewLine(content: string | null, max = 60): string {
  if (!content) return "";
  const line = content.replace(/\*+/g, "").replace(/\s+/g, " ").trim();
  const chars = [...line];
  return chars.length > max ? `${chars.slice(0, max).join("")}…` : line;
}
