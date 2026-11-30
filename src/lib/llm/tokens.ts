/**
 * 토큰 수 근사치 (명세서 §8 "토큰 예산"). 프롬프트 조립에서 예산 안에 들어가는지 볼 때만 쓴다.
 * 실제 사용량은 응답의 usage 값으로 `generation_logs`에 남으므로, 계수는 그 값을 보고 보정한다.
 *
 * - 한글·한자·가나: 글자당 약 1토큰 (Gemini·DeepSeek 토크나이저에서 대략 0.7~1.3)
 * - 그 밖(영문·숫자·공백·기호): 4글자당 약 1토큰
 * 넉넉하게(많게) 세는 편이 예산을 넘기지 않아 안전하다.
 */

export const CJK_TOKENS_PER_CHAR = 1;
export const OTHER_CHARS_PER_TOKEN = 4;

const CJK = /[ᄀ-ᇿ぀-ヿ㄰-㆏㐀-鿿가-힯豈-﫿]/u;

export function estimateTokens(text: string): number {
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (CJK.test(ch)) cjk += 1;
    else other += 1;
  }
  return Math.ceil(cjk * CJK_TOKENS_PER_CHAR + other / OTHER_CHARS_PER_TOKEN);
}
