/**
 * 예시 대화(상황 예시) 형식. 화면에서는 한 줄씩 [나 / 캐릭터 / 내레이션]을 골라 입력하고,
 * DB(`characters.example_dialogues` text, 2,000자 check)에는 아래 텍스트로 저장한다.
 *
 *   {{user}}: 여기 메뉴는 뭐가 있어요?
 *   {{narrator}}: 리아가 칠판을 가리킨다.
 *   {{char}}: 오늘은 딸기우유뿐이에요.
 *
 * - 줄 머리표(`{{user}}:` 등)로 줄을 나눈다. 머리표 없이 이어지는 줄은 앞 줄에 이어 붙인다(한 줄 안의 줄바꿈).
 * - 프롬프트 조립(M1-5)에서 이 형식을 파싱해 사용자/캐릭터/서술로 나눠 넣는다.
 * 순수 모듈(클라이언트·서버 공용, 테스트 대상).
 */

export const DIALOGUE_ROLES = ["user", "char", "narrator"] as const;
export type DialogueRole = (typeof DIALOGUE_ROLES)[number];

export type DialogueLine = { role: DialogueRole; text: string };

const MARKER = /^\{\{(user|char|narrator)\}\}:[ \t]?/;

export function parseExampleDialogue(raw: string | null | undefined): DialogueLine[] {
  if (!raw) return [];
  const lines: DialogueLine[] = [];
  for (const row of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const m = MARKER.exec(row);
    if (m) {
      lines.push({ role: m[1] as DialogueRole, text: row.slice(m[0].length) });
    } else if (lines.length > 0) {
      lines[lines.length - 1].text += `\n${row}`;
    } else if (row.trim() !== "") {
      // 머리표가 없는 옛 형식(자유 입력)은 캐릭터 대사로 본다
      lines.push({ role: "char", text: row });
    }
  }
  return lines.map((l) => ({ ...l, text: l.text.trim() }));
}

/** 빈 줄은 빼고, 각 줄의 앞뒤 공백을 정리해 저장 형식으로 만든다. */
export function serializeExampleDialogue(lines: DialogueLine[]): string {
  return lines
    .map((l) => ({ role: l.role, text: l.text.replace(/\r\n?/g, "\n").trim() }))
    .filter((l) => l.text !== "")
    .map((l) => `{{${l.role}}}: ${l.text}`)
    .join("\n");
}

/** 캐릭터 대사가 한 줄 이상 있는지(필수 조건). */
export function hasCharacterLine(raw: string): boolean {
  return parseExampleDialogue(raw).some((l) => l.role === "char" && l.text !== "");
}
