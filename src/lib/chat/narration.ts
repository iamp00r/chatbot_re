/**
 * 채팅 메시지의 서술 형식 파서 (M1-6, F-CH-6). 순수 함수라 클라이언트·서버·테스트에서 같이 쓴다.
 *
 * 허용 목록만 해석한다:
 * - 블록: `---` 구분선, `- ` 목록, `1. ` 번호 목록, `> ` 인용, 그 밖은 문단(줄바꿈 유지)
 * - 인라인: `*행동*` 지문(이탤릭·회색), `**볼드**` (서로 안에 넣을 수 있다)
 *
 * 그 밖의 마크다운(링크·이미지·제목·표·코드)과 HTML은 **해석하지 않고 글자 그대로** 둔다.
 * 결과는 HTML 문자열이 아니라 트리이고, 화면은 이 트리를 React 요소로 그린다(글자는 React가 이스케이프).
 * 그래서 모델이나 사용자가 `<img onerror>`·`[x](javascript:…)`를 써도 글자로만 보인다(인젝션 방지).
 *
 * 스트리밍 중에는 글이 중간에 끊겨 있다. 닫히지 않은 `*`·`**`는 글자 그대로 보이다가 닫히는 순간 서식이 된다.
 */

export type Inline =
  string | { type: "em"; children: Inline[] } | { type: "strong"; children: Inline[] };

export type Block =
  | { type: "paragraph"; children: Inline[] }
  | { type: "hr" }
  | { type: "ul"; items: Inline[][] }
  | { type: "ol"; start: number; items: Inline[][] }
  | { type: "quote"; children: Inline[] };

const HR = /^ {0,3}-{3,}\s*$/;
const UL = /^ {0,3}-\s+(.*)$/;
const OL = /^ {0,3}(\d{1,3})\.\s+(.*)$/;
const QUOTE = /^ {0,3}>\s?(.*)$/;

type LineKind =
  | { kind: "blank" }
  | { kind: "hr" }
  | { kind: "ul"; text: string }
  | { kind: "ol"; num: number; text: string }
  | { kind: "quote"; text: string }
  | { kind: "text"; text: string };

function classify(line: string): LineKind {
  if (line.trim() === "") return { kind: "blank" };
  if (HR.test(line)) return { kind: "hr" };
  const ul = UL.exec(line);
  if (ul) return { kind: "ul", text: ul[1] };
  const ol = OL.exec(line);
  if (ol) return { kind: "ol", num: Number(ol[1]), text: ol[2] };
  const quote = QUOTE.exec(line);
  if (quote) return { kind: "quote", text: quote[1] };
  return { kind: "text", text: line };
}

export function parseNarration(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n").map(classify);
  const blocks: Block[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    switch (line.kind) {
      case "blank":
        i++;
        break;
      case "hr":
        blocks.push({ type: "hr" });
        i++;
        break;
      case "ul": {
        const items: Inline[][] = [];
        while (i < lines.length && lines[i].kind === "ul") {
          items.push(parseInline((lines[i] as { text: string }).text));
          i++;
        }
        blocks.push({ type: "ul", items });
        break;
      }
      case "ol": {
        const items: Inline[][] = [];
        const start = line.num;
        while (i < lines.length && lines[i].kind === "ol") {
          items.push(parseInline((lines[i] as { text: string }).text));
          i++;
        }
        blocks.push({ type: "ol", start, items });
        break;
      }
      case "quote": {
        const texts: string[] = [];
        while (i < lines.length && lines[i].kind === "quote") {
          texts.push((lines[i] as { text: string }).text);
          i++;
        }
        blocks.push({ type: "quote", children: parseInline(texts.join("\n")) });
        break;
      }
      case "text": {
        const texts: string[] = [];
        while (i < lines.length && lines[i].kind === "text") {
          texts.push((lines[i] as { text: string }).text);
          i++;
        }
        blocks.push({ type: "paragraph", children: parseInline(texts.join("\n")) });
        break;
      }
    }
  }
  return blocks;
}

const isSpace = (ch: string | undefined) => ch === undefined || /\s/.test(ch);

/** `**`로 여는 곳(from)에 맞는 닫는 `**`의 위치. 없으면 -1. `***굵은 지문***`처럼 별이 이어지면 맨 끝 쌍을 쓴다. */
function findStrongEnd(s: string, from: number): number {
  if (isSpace(s[from + 2])) return -1;
  let j = s.indexOf("**", from + 3);
  while (j !== -1) {
    while (s[j + 2] === "*") j++;
    if (!isSpace(s[j - 1])) return j;
    j = s.indexOf("**", j + 2);
  }
  return -1;
}

/** `*`로 여는 곳(from)에 맞는 닫는 `*`의 위치. 안의 `**…**`는 건너뛴다. 없으면 -1. */
function findEmEnd(s: string, from: number): number {
  if (isSpace(s[from + 1])) return -1;
  let k = from + 1;
  while (k < s.length) {
    if (s.startsWith("**", k)) {
      const end = findStrongEnd(s, k);
      if (end !== -1) {
        k = end + 2;
        continue;
      }
    }
    if (s[k] === "*" && k > from + 1 && !isSpace(s[k - 1])) return k;
    k++;
  }
  return -1;
}

export function parseInline(s: string): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) out.push(text);
    text = "";
  };
  let i = 0;
  while (i < s.length) {
    if (s[i] !== "*") {
      text += s[i];
      i++;
      continue;
    }
    if (s.startsWith("**", i)) {
      const end = findStrongEnd(s, i);
      if (end !== -1) {
        flush();
        out.push({ type: "strong", children: parseInline(s.slice(i + 2, end)) });
        i = end + 2;
        continue;
      }
    }
    const end = findEmEnd(s, i);
    if (end !== -1) {
      flush();
      out.push({ type: "em", children: parseInline(s.slice(i + 1, end)) });
      i = end + 1;
      continue;
    }
    text += "*";
    i++;
  }
  flush();
  return out;
}
