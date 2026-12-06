/**
 * 다인캐 화자 선택 (M3-2, 명세서 §7.1, SillyTavern 그룹챗 "자연 순서" 참고). 규칙 기반 순수 함수라 테스트한다.
 *
 *   후보 = 장면에 있는 캐릭터(in_scene)
 *   1. 입력에 이름이 나온 후보 중 글에서 먼저 나온 캐릭터
 *   2. 아니면 수다 정도(talkativeness) 가중 랜덤
 *   후보가 한 명뿐이면 그 캐릭터(1:1 작품은 늘 같은 화자)
 *
 * 보내기(reply)와 이어 말하기(continue)의 차이:
 * - 이어 말하기: 글 = 마지막 메시지, 방금 말한 캐릭터는 후보에서 뺀다(같은 캐릭터 연속 발화 없음, 명세 그대로).
 *   후보가 방금 말한 캐릭터 하나뿐이면 이어 말하지 않는다(null).
 * - 보내기: 글 = 내 메시지. **명세와 달리 방금 말한 캐릭터를 빼지 않는다**(M3-A 구현 때 판단). 사용자가 막 대답한
 *   캐릭터에게 이름 없이 말을 이어 가는 일이 가장 흔해서, 빼면 2인 작품은 화자가 기계적으로 번갈아 바뀐다.
 *   대신 가중 랜덤에서 방금 말한 캐릭터(지금 대화 상대)에 CONVERSATION_BONUS를 더해 대체로 이어 말하게 하고,
 *   다른 캐릭터도 수다 정도만큼 끼어든다. 이름을 부르면 방금 말한 캐릭터라도 그 캐릭터가 답한다.
 */

export type SpeakerCandidate = {
  id: string;
  name: string;
  /** 0~1. 높을수록 이름이 안 나왔을 때 자주 끼어든다 */
  talkativeness: number;
};

export type SelectSpeakerInput = {
  /** 장면에 있는 캐릭터(작품 순서대로) */
  candidates: SpeakerCandidate[];
  /** 이름을 찾을 글: 보내기면 내 메시지, 이어 말하기면 마지막 메시지 */
  text: string;
  /** 방금(마지막으로) 말한 캐릭터 */
  lastSpeakerId: string | null;
  /** 이어 말하기(같은 캐릭터 연속 금지) */
  continuing?: boolean;
  /** 0 이상 1 미만 난수(테스트에서 고정) */
  random?: () => number;
};

export type SpeakerChoice = {
  id: string;
  reason: "only" | "mentioned" | "random";
};

/**
 * 글에서 캐릭터를 부를 때 쓰는 이름들. 전체 이름 + 띄어 쓴 이름의 각 낱말(2자 이상) +
 * 한글 세 글자 이름이면 성을 뗀 두 글자("한서윤" → "서윤"). 사용자는 보통 이름만 부른다.
 */
export function callNames(name: string): string[] {
  const full = name.trim();
  const names = new Set<string>([full]);
  for (const part of full.split(/\s+/)) if ([...part].length >= 2) names.add(part);
  const chars = [...full];
  if (chars.length === 3 && /^[가-힣]{3}$/.test(full)) names.add(chars.slice(1).join(""));
  return [...names].filter((n) => n !== "");
}

/**
 * 글에서 처음 이름이 나온 위치(없으면 -1). 한글 이름 뒤에는 조사가 붙으므로 뒤 경계는 보지 않고,
 * 앞은 다른 글자에 붙어 있지 않을 때만 센다("이서윤"의 "서윤"은 이름 "서윤"이 아니다).
 */
export function mentionIndex(text: string, name: string): number {
  let best = -1;
  for (const n of callNames(name)) {
    let from = 0;
    while (from <= text.length) {
      const at = text.indexOf(n, from);
      if (at < 0) break;
      const before = at > 0 ? text[at - 1] : "";
      if (!/[\p{L}\p{N}]/u.test(before)) {
        if (best < 0 || at < best) best = at;
        break;
      }
      from = at + 1;
    }
  }
  return best;
}

/** 보내기에서 방금 말한 캐릭터(대화 상대)에 더하는 가중치. 수다 0.5 두 명이면 1.5 : 0.5 = 75% */
export const CONVERSATION_BONUS = 1;

function weightedPick(
  cands: SpeakerCandidate[],
  random: () => number,
  bonusId: string | null,
): SpeakerCandidate {
  // 수다 정도 0이어도 아주 가끔은 뽑히게 바닥을 둔다
  const weights = cands.map(
    (c) =>
      Math.max(0.05, Math.min(1, c.talkativeness)) + (c.id === bonusId ? CONVERSATION_BONUS : 0),
  );
  const total = weights.reduce((a, b) => a + b, 0);
  let r = random() * total;
  for (let i = 0; i < cands.length; i++) {
    r -= weights[i];
    if (r < 0) return cands[i];
  }
  return cands[cands.length - 1];
}

export function selectSpeaker(input: SelectSpeakerInput): SpeakerChoice | null {
  const { candidates, text, lastSpeakerId, continuing = false } = input;
  const random = input.random ?? Math.random;
  if (candidates.length === 0) return null;

  // 이어 말하기는 방금 말한 캐릭터를 늘 뺀다. 보내기는 모두 후보
  const pool = continuing ? candidates.filter((c) => c.id !== lastSpeakerId) : candidates;
  if (pool.length === 0) return null;
  if (pool.length === 1) return { id: pool[0].id, reason: "only" };

  const mentioned = pool
    .map((c) => ({ c, at: mentionIndex(text, c.name) }))
    .filter((x) => x.at >= 0)
    .sort((a, b) => a.at - b.at);
  if (mentioned.length > 0) return { id: mentioned[0].c.id, reason: "mentioned" };

  return {
    id: weightedPick(pool, random, continuing ? null : lastSpeakerId).id,
    reason: "random",
  };
}

/**
 * 끼어들기 (M3 묶음 A 검수, 2026-12-06 사용자 결정). 화자를 고르는 화면(다음 화자·장면 메뉴)은 몰입을 깬다고 빼고,
 * 답이 끝나면 서버가 "다른 캐릭터가 자연스럽게 끼어들지"를 정한다. 캐릭터마다 따로 생성하므로 화자 관점(아는 것만)은 그대로.
 *
 *   후보 = 장면의 캐릭터 중 방금 말한 캐릭터를 뺀 나머지
 *   0. 내 메시지 뒤 캐릭터 답이 이미 1 + MAX_CHIME_INS개면 끝
 *   1. 방금 답에 이름이 나온 캐릭터(말을 걸었거나 언급됨) → 그 캐릭터
 *   2. 내 메시지에서 부른 캐릭터 중 이번 차례에 아직 말하지 않은 캐릭터 → 그 캐릭터("서윤, 도현 둘 다 어때?")
 *   3. 아니면 수다 정도 × CHIME_CHANCE 확률로(두 번째 끼어들기는 절반) 수다 정도 가중 랜덤
 */

/** 내 메시지 하나 뒤에 다른 캐릭터가 끼어드는 최대 횟수 */
export const MAX_CHIME_INS = 2;
/** 이름이 안 나왔을 때 끼어들 확률 = 수다 정도 × 이 값(수다 0.5면 30%) */
export const CHIME_CHANCE = 0.6;

export type ChimeInInput = {
  /** 장면에 있는 캐릭터(작품 순서대로) */
  candidates: SpeakerCandidate[];
  /** 방금 끝난 답 */
  lastReply: { speakerId: string; text: string };
  /** 이번 차례(내 마지막 메시지 뒤)에 이미 말한 캐릭터들, 말한 순서대로(방금 답 포함) */
  spokeThisTurn: string[];
  /** 내 마지막 메시지(없으면 "") */
  userText: string;
  random?: () => number;
};

export function decideChimeIn(input: ChimeInInput): SpeakerChoice | null {
  const { candidates, lastReply, spokeThisTurn, userText } = input;
  const random = input.random ?? Math.random;
  const chimes = spokeThisTurn.length - 1; // 첫 답은 끼어들기가 아니다
  if (chimes >= MAX_CHIME_INS) return null;
  const pool = candidates.filter((c) => c.id !== lastReply.speakerId);
  if (pool.length === 0) return null;

  const firstMentioned = (text: string, among: SpeakerCandidate[]) =>
    among
      .map((c) => ({ c, at: mentionIndex(text, c.name) }))
      .filter((x) => x.at >= 0)
      .sort((a, b) => a.at - b.at)[0]?.c;

  const inReply = firstMentioned(lastReply.text, pool);
  if (inReply) return { id: inReply.id, reason: "mentioned" };
  const called = firstMentioned(
    userText,
    pool.filter((c) => !spokeThisTurn.includes(c.id)),
  );
  if (called) return { id: called.id, reason: "mentioned" };

  // 수다 정도가 가장 높은 후보 기준 확률. 끼어들 때마다 절반으로
  const top = Math.max(...pool.map((c) => Math.max(0, Math.min(1, c.talkativeness))));
  const chance = (top * CHIME_CHANCE) / 2 ** chimes;
  if (random() >= chance) return null;
  return { id: weightedPick(pool, random, null).id, reason: "random" };
}
