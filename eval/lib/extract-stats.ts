/**
 * 추출 품질 자동 지표 (M2-13). 사람 검수(정밀도)를 돕는 보조 지표이고, 점수 자체는 사람이 매긴다.
 */

type WithSubjects = { content: string; subjects: string[] };

/**
 * 대상 누락: 기억 문장에 나오는 이름(같은 방의 다른 기억들의 대상 이름) 중 이 기억의 대상에 없는 것.
 * 묶음 D 그래프 검수에서 본 문제("기억 하나에서 AI가 대상 페나코니를 빠뜨림")를 센다.
 * 두 글자 미만 이름은 오탐이 많아 뺀다.
 */
export function missingSubjects(m: WithSubjects, all: WithSubjects[]): string[] {
  const names = new Set(all.flatMap((x) => x.subjects).filter((n) => n.length >= 2));
  const mine = new Set(m.subjects);
  return [...names].filter((n) => !mine.has(n) && m.content.includes(n)).sort();
}

/** 순서를 유지하며 n개를 고르게 뽑는다(앞·중간·뒤가 고루 들어가게). n ≥ 길이면 전부 */
export function sampleEvenly<T>(items: T[], n: number): T[] {
  if (n >= items.length) return items;
  if (n <= 0) return [];
  const step = items.length / n;
  return Array.from({ length: n }, (_, i) => items[Math.floor(i * step)]);
}
