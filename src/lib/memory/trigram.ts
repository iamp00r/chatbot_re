/**
 * pg_trgm의 similarity()를 JS로 옮긴 것(명세서 §6.2 적용 3단계: 이름·별칭 trigram 유사도 0.8 이상이면 같은 노드).
 * 적용 계획(`plan.ts`)을 DB 없이 순수 함수로 두려고 직접 계산한다.
 *
 * pg_trgm 규칙: 소문자로 바꾸고, 글자·숫자가 아닌 것으로 단어를 나눈 뒤, 단어마다 앞에 공백 둘·뒤에 공백 하나를 붙여
 * 연속한 세 글자를 모은다. 유사도 = 공통 trigram 수 / 합집합 trigram 수.
 */
export function trigrams(text: string): Set<string> {
  const set = new Set<string>();
  const words = text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
  for (const word of words) {
    const chars = [" ", " ", ...word, " "];
    for (let i = 0; i + 2 < chars.length; i++) set.add(chars.slice(i, i + 3).join(""));
  }
  return set;
}

export function similarity(a: string, b: string): number {
  const ta = trigrams(a);
  const tb = trigrams(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return common / (ta.size + tb.size - common);
}

/** 방 안 노드 이름 비교 키: 대소문자·공백 무시(DB 유니크 인덱스 mem_nodes_room_name_unique와 같다) */
export function nameKey(name: string): string {
  return name.replace(/\s+/g, "").toLowerCase();
}
