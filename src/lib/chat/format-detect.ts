import { checkReply } from "./reply-checks";

/**
 * 답 형식 자동 감지 (M1-14, 사용자 결정 2026-12-02: "기본은 정하되 사용자가 다르게 쓰거나 고치면 맞춘다").
 *
 * 기본 형식: 지문은 *별표* 안 평서문, 대사는 따옴표 없이.
 * 사용자가 자기 메시지에서 대사를 큰따옴표로 감싸 쓰거나, 캐릭터 답을 고쳐(M1-8) 따옴표를 넣으면
 * 그 형식(대사 큰따옴표)으로 바꾼다. 순수 함수라 DB·LLM 없이 테스트한다.
 */

export type DialogueStyle = "plain" | "quotes";

export type FormatSample = {
  role: "user" | "character" | "narrator" | "system";
  content: string;
  /** 사용자가 고친 메시지(edited_at이 있음) */
  edited?: boolean;
};

/** 최근 몇 개의 표본을 볼지 */
export const FORMAT_WINDOW = 8;
/** 사용자가 고친 캐릭터 답은 자기 메시지보다 뚜렷한 신호라 더 무겁게 센다 */
export const EDITED_WEIGHT = 2;

/** 지문(*…*), 따옴표 안, OOC(<…>)를 빼고 남은 한글이 있으면 따옴표 없는 대사가 있다 */
function hasPlainDialogue(text: string): boolean {
  const rest = text
    .replace(/\*[^*\n]*\*/g, " ")
    .replace(/"[^"\n]*"|“[^”\n]*”/g, " ")
    .replace(/<[^>\n]*>/g, " ");
  return /\p{Script=Hangul}{2,}/u.test(rest);
}

/**
 * 사용자 메시지와 사용자가 고친 캐릭터 답에서, 대사를 따옴표로 쓰는 쪽과 그냥 쓰는 쪽에 표를 던진다.
 * 따옴표 쪽이 더 많으면 "quotes", 아니면(동률·표본 없음 포함) 기본 "plain".
 */
export function detectDialogueStyle(
  history: FormatSample[],
  names: { user: string; char: string },
  /** 반응 기록에서 고친 답의 따옴표를 넣은/뺀 횟수(M1-16). 고친 답과 같은 무게로 더한다 */
  prior?: { quotes: number; plain: number },
): DialogueStyle {
  const samples = history
    .filter((m) => m.role === "user" || (m.role === "character" && m.edited))
    .slice(-FORMAT_WINDOW);
  let quotes = (prior?.quotes ?? 0) * EDITED_WEIGHT;
  let plain = (prior?.plain ?? 0) * EDITED_WEIGHT;
  for (const m of samples) {
    const weight = m.role === "character" ? EDITED_WEIGHT : 1;
    const quoted = checkReply(m.content, { userName: names.user, charName: names.char }).quotedLines
      .length;
    if (quoted > 0) quotes += weight;
    else if (hasPlainDialogue(m.content)) plain += weight;
  }
  return quotes > plain ? "quotes" : "plain";
}
