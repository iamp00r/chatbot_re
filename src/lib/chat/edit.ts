/**
 * 메시지 수정 규칙 (M1-8). 클라이언트·서버 공용 순수 함수. DB 함수 edit_message와 같은 값을 쓴다.
 */

/** 고칠 때 글자 수 한도: 내 메시지 2,000자(보낼 때와 같음), 캐릭터·내레이션 4,000자 */
export function editLimit(role: string): number {
  return role === "user" ? 2000 : 4000;
}

/** DB 함수와 같은 정리: 줄바꿈을 \n으로, 앞뒤 공백 제거 */
export function normalizeEdit(content: string): string {
  return content.replace(/\r\n?/g, "\n").trim();
}

/** 저장할 수 있는지. 문제가 있으면 화면에 보여 줄 문구 */
export function checkEdit(role: string, content: string): string | null {
  const text = normalizeEdit(content);
  if (text === "") return "내용을 입력하세요.";
  const limit = editLimit(role);
  if ([...text].length > limit) return `${limit.toLocaleString()}자까지 쓸 수 있어요.`;
  return null;
}
