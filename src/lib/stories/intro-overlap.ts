import { parseExampleDialogue } from "@/lib/characters/example-dialogue";

/**
 * 인트로와 등장 캐릭터의 예시 대화가 겹치는지 검사한다(명세 §8 "제작 경험담에서 가져온 규칙").
 * 인트로 장면과 같은 장면이 예시 대화에 있으면 모델이 그 대사를 그대로 되풀이하기 쉽다.
 *
 * 방법: 공백·문장부호를 뺀 "글자 2개 묶음(bigram)"으로 비교한다. 한국어는 조사·어미가 붙어 단어 단위 비교가
 * 잘 안 맞고, 형태소 분석기는 무겁다. 예시 대화의 한 줄이 가진 bigram 중 몇 %가 인트로에도 있는지(포함률)를
 * 본다. 짧은 줄("네.", "응")은 우연히 겹치기 쉬워 bigram 8개 미만이면 건너뛴다.
 *
 * 저장을 막지 않는 경고다. 순수 함수(클라이언트에서 입력 중 계산).
 */

export const OVERLAP_THRESHOLD = 0.6;
const MIN_BIGRAMS = 8;

function bigrams(text: string): Set<string> {
  // 글자(모든 문자 체계)와 숫자만 남긴다
  const chars = Array.from(text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ""));
  const set = new Set<string>();
  for (let i = 0; i + 1 < chars.length; i++) set.add(chars[i] + chars[i + 1]);
  return set;
}

export type IntroOverlap = {
  /** 가장 많이 겹친 예시 대화 줄(원문) */
  line: string;
  /** 그 줄의 bigram 중 인트로에도 있는 비율(0~1) */
  ratio: number;
};

/** 겹침이 기준 이상이면 가장 많이 겹친 줄을, 아니면 null. */
export function findIntroOverlap(
  intro: string,
  exampleDialogues: string | null | undefined,
): IntroOverlap | null {
  // 인트로도 줄 단위 저장 형식이다. 줄 머리표({{narrator}} 등)는 빼고 내용만 비교한다
  const introGrams = bigrams(
    parseExampleDialogue(intro)
      .map((l) => l.text)
      .join("\n"),
  );
  if (introGrams.size === 0) return null;

  let best: IntroOverlap | null = null;
  for (const { text } of parseExampleDialogue(exampleDialogues)) {
    const grams = bigrams(text);
    if (grams.size < MIN_BIGRAMS) continue;
    let shared = 0;
    for (const g of grams) if (introGrams.has(g)) shared++;
    const ratio = shared / grams.size;
    if (ratio >= OVERLAP_THRESHOLD && (!best || ratio > best.ratio)) best = { line: text, ratio };
  }
  return best;
}
