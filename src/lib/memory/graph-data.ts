/**
 * 기억 그래프(M2-9, 묶음 D)에 그릴 데이터를 기억 보기 데이터에서 계산한다 — 순수 함수(화면·테스트가 같이 쓴다).
 *
 * 1) 같은 기억에 함께 나온 점끼리의 연한 선(공출현). 소설 인물 관계망 연구의 기본 방법(같은 장면에 함께 나온 횟수로
 *    잇는다)을 기억 단위로 옮겼다. 추출이 만드는 "관계"는 사람끼리라 장소·물건은 선이 없었는데(2026-12-04 실데이터:
 *    관계 9개 모두 캐릭터→나), 기억의 73%는 대상을 2개 이상 묶고 있었다.
 * 2) 관계 변화 이력: 관계가 바뀌면 새 관계가 이전 관계를 대체(superseded_by)하므로, 대체 사슬을 거꾸로 따라간다.
 */

/** 대상이 이보다 많이 묶인 기억은 공출현에서 뺀다(짝 수가 n²로 늘어 실타래가 된다) */
export const MAX_CO_SUBJECTS = 6;

export type CoMemory = { id: string; status: string; subjects: string[] };
export type CoPair = { a: string; b: string; count: number; memoryIds: string[] };

/** 두 점을 순서 없이 가리키는 키 */
export const pairKey = (x: string, y: string) => (x < y ? `${x}|${y}` : `${y}|${x}`);

/**
 * 유효한 기억마다 묶인 대상(nodeIds 안의 것만) 짝을 세어, 함께 나온 기억이 많은 순으로 돌려준다.
 * a < b(문자열 순). 같은 기억에 같은 대상이 두 번 있어도 한 번으로 센다.
 */
export function coOccurrence(memories: CoMemory[], nodeIds: Set<string>): CoPair[] {
  const pairs = new Map<string, CoPair>();
  for (const m of memories) {
    if (m.status !== "active") continue;
    const subjects = [...new Set(m.subjects.filter((s) => nodeIds.has(s)))].sort();
    if (subjects.length < 2 || subjects.length > MAX_CO_SUBJECTS) continue;
    for (let i = 0; i < subjects.length; i++) {
      for (let j = i + 1; j < subjects.length; j++) {
        const key = pairKey(subjects[i], subjects[j]);
        const p = pairs.get(key) ?? { a: subjects[i], b: subjects[j], count: 0, memoryIds: [] };
        p.count++;
        p.memoryIds.push(m.id);
        pairs.set(key, p);
      }
    }
  }
  return [...pairs.values()].sort(
    (x, y) => y.count - x.count || pairKey(x.a, x.b).localeCompare(pairKey(y.a, y.b)),
  );
}

export type HistoryEdge = {
  id: string;
  status: string;
  supersededBy?: string | null;
};

/**
 * 관계 id의 이전 관계들(오래된 것부터). 대체된(superseded) 관계 중 supersededBy가 이어지는 것만 따라간다.
 * 되감기로 무효가 된(invalidated) 관계는 "변화"가 아니라 없던 일이라 넣지 않는다.
 */
export function edgeHistory<E extends HistoryEdge>(edges: E[], id: string): E[] {
  const byNext = new Map<string, E>();
  for (const e of edges) {
    if (e.status === "superseded" && e.supersededBy) byNext.set(e.supersededBy, e);
  }
  const out: E[] = [];
  const seen = new Set([id]);
  let prev = byNext.get(id);
  while (prev && !seen.has(prev.id) && out.length < 20) {
    seen.add(prev.id);
    out.unshift(prev);
    prev = byNext.get(prev.id);
  }
  return out;
}

/** "12~34번 메시지" / "34번 메시지부터" / "" — 관계가 유효했던 구간 */
export function seqRange(from: number | null | undefined, to: number | null | undefined): string {
  if (from != null && to != null)
    return from === to ? `${from}번 메시지` : `${from}~${to}번 메시지`;
  if (from != null) return `${from}번 메시지부터`;
  if (to != null) return `${to}번 메시지까지`;
  return "";
}
