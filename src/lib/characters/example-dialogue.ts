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
 * - 다인캐(M3-1): 작품 인트로는 등장 캐릭터가 여럿일 수 있어 `{{char2}}:`~`{{char4}}:`로 몇 번째 캐릭터인지 적는다
 *   (`{{char}}` = 첫 캐릭터라 기존 1명 데이터는 그대로 읽힌다). 줄의 `char`(2~4)에 담고, 첫 캐릭터면 칸을 두지 않는다.
 *   캐릭터의 예시 대화는 그 캐릭터 혼자라 `{{char}}`만 쓴다.
 * 순수 모듈(클라이언트·서버 공용, 테스트 대상).
 */

export const DIALOGUE_ROLES = ["user", "char", "narrator"] as const;
export type DialogueRole = (typeof DIALOGUE_ROLES)[number];

/** `char`: 등장 캐릭터 순서(2~4). 첫 캐릭터·사용자·내레이션 줄에는 없다 */
export type DialogueLine = { role: DialogueRole; text: string; char?: number };

/** 인트로에 적을 수 있는 등장 캐릭터 수(M3-1, 작품당 2~4명) */
export const MAX_STORY_CHARACTERS = 4;

const MARKER = /^\{\{(user|char([2-4])?|narrator)\}\}:[ \t]?/;

export function parseExampleDialogue(raw: string | null | undefined): DialogueLine[] {
  if (!raw) return [];
  const lines: DialogueLine[] = [];
  for (const row of raw.replace(/\r\n?/g, "\n").split("\n")) {
    const m = MARKER.exec(row);
    if (m) {
      const text = row.slice(m[0].length);
      lines.push(
        m[2] ? { role: "char", text, char: Number(m[2]) } : { role: m[1] as DialogueRole, text },
      );
    } else if (lines.length > 0) {
      lines[lines.length - 1].text += `\n${row}`;
    } else if (row.trim() !== "") {
      // 머리표가 없는 옛 형식(자유 입력)은 캐릭터 대사로 본다
      lines.push({ role: "char", text: row });
    }
  }
  return lines.map((l) => ({ ...l, text: l.text.trim() }));
}

/** 줄 머리표. 두 번째 캐릭터부터 `{{char2}}` */
function marker(l: DialogueLine): string {
  return l.role === "char" && l.char && l.char >= 2 ? `char${l.char}` : l.role;
}

/** 이 줄을 말하는 등장 캐릭터 순서(0부터). 캐릭터 줄이 아니면 null */
export function charIndexOf(l: DialogueLine): number | null {
  if (l.role !== "char") return null;
  return l.char && l.char >= 2 ? l.char - 1 : 0;
}

/** 빈 줄은 빼고, 각 줄의 앞뒤 공백을 정리해 저장 형식으로 만든다. */
export function serializeExampleDialogue(lines: DialogueLine[]): string {
  return lines
    .map((l) => ({ ...l, text: l.text.replace(/\r\n?/g, "\n").trim() }))
    .filter((l) => l.text !== "")
    .map((l) => `{{${marker(l)}}}: ${l.text}`)
    .join("\n");
}

/** 캐릭터 대사가 한 줄 이상 있는지(필수 조건). */
export function hasCharacterLine(raw: string): boolean {
  return parseExampleDialogue(raw).some((l) => l.role === "char" && l.text !== "");
}
