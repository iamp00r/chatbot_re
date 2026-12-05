import { serializeExampleDialogue, type DialogueLine } from "@/lib/characters/example-dialogue";
import { countChars, normalizeText } from "@/lib/characters/fields";

/**
 * AI 초안을 칸 한도 안으로 맞춘다(M2.5-2·3). 모델에 글자 수를 알려 줘도 넘길 때가 있어서,
 * 저장 버튼이 막히지 않게 서버에서 한 번 더 자른다. 순수 함수(테스트 대상).
 */

/** 한도를 넘으면 마지막 문장 끝(. ! ? … 다음 공백·줄바꿈)에서 자른다. 문장 끝이 너무 앞이면 글자로 자른다. */
export function fitText(raw: string, max: number, opts: { singleLine?: boolean } = {}): string {
  let t = normalizeText(raw ?? "").trim();
  if (opts.singleLine) t = t.replace(/\s+/g, " ");
  if (countChars(t) <= max) return t;
  const chars = Array.from(t).slice(0, max);
  const cut = chars.join("");
  const m = /^[\s\S]*[.!?…다요](?=\s|$)/.exec(cut);
  if (m && countChars(m[0]) >= max * 0.6) return m[0].trim();
  return cut.trim();
}

/** 줄 단위 칸(예시 대화·인트로): 저장 형식이 한도를 넘지 않을 때까지 뒤에서부터 줄을 뺀다. 빈 줄은 버린다. */
export function fitLines(lines: DialogueLine[], max: number): string {
  const kept = lines
    .map((l) => ({ ...l, text: normalizeText(l.text ?? "").trim() }))
    .filter((l) => l.text !== "");
  while (kept.length > 1 && countChars(serializeExampleDialogue(kept)) > max) kept.pop();
  const out = serializeExampleDialogue(kept);
  // 한 줄만 남았는데도 길면 그 줄을 자른다
  if (countChars(out) > max && kept.length === 1) {
    const head = serializeExampleDialogue([{ ...kept[0], text: "x" }]).slice(0, -1);
    return head + fitText(kept[0].text, max - countChars(head));
  }
  return out;
}
