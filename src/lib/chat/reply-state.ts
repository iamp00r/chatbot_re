/**
 * 상태창(M2-19, 묶음 C2). 캐릭터 답 맨 앞의 `<상태>…</상태>` 블록을 떼어 따로 저장하고 말풍선 위에 보인다.
 * 순수 함수 — 서버(저장)와 화면(스트리밍 중 표시)이 같이 쓴다.
 *
 * 모델이 쓰는 모양(프롬프트 v3):
 *   <상태>
 *   시각: 저녁 7시쯤
 *   장소: 서점 계산대
 *   기분: 설렘
 *   속마음: 오늘은 꼭 말해야지
 *   </상태>
 *   (본문)
 * 맨 앞이 아니어도(끝에 쓰는 등) 한 번은 찾아 뗀다. 못 읽으면 상태 없이 글 전체가 본문이다.
 */

export type ReplyState = {
  time: string | null;
  place: string | null;
  mood: string | null;
  thought: string | null;
};

export const REPLY_STATE_FIELDS = [
  ["time", "시각"],
  ["place", "장소"],
  ["mood", "기분"],
  ["thought", "속마음"],
] as const satisfies readonly (readonly [keyof ReplyState, string])[];

const OPEN = "<상태>";
const CLOSE = "</상태>";
const FIELD_MAX = 80;

function clip(text: string): string | null {
  const s = text.replace(/\s+/g, " ").trim();
  if (!s) return null;
  const chars = [...s];
  return chars.length > FIELD_MAX ? `${chars.slice(0, FIELD_MAX - 1).join("")}…` : s;
}

/** 블록 안 글 → 상태. 항목이 하나도 없으면 null */
export function parseStateBody(body: string): ReplyState | null {
  const state: ReplyState = { time: null, place: null, mood: null, thought: null };
  for (const raw of body.split(/\n|\|/)) {
    const line = raw.replace(/^\s*[-*·•]\s*/, "").trim();
    const i = line.search(/[:：]/);
    if (i <= 0) continue;
    const label = line.slice(0, i).replace(/\s+/g, "");
    const field = REPLY_STATE_FIELDS.find(([, l]) => l === label)?.[0];
    if (field && !state[field]) state[field] = clip(line.slice(i + 1));
  }
  return Object.values(state).some((v) => v !== null) ? state : null;
}

export type SplitReply = {
  state: ReplyState | null;
  /** 상태 블록을 뗀 본문 */
  body: string;
  /** 스트리밍 중: 상태 블록을 아직 다 받지 못함(화면은 본문을 아직 그리지 않는다) */
  pending: boolean;
};

/**
 * 답 글 → 상태 + 본문. `final`이 아니면(스트리밍 중) 닫히지 않은 블록·맨 앞의 "<상" 같은 조각을 기다린다.
 * `final`이면 닫히지 않은 블록은 여는 태그만 떼고 글 전체를 본문으로 둔다(상태 없음).
 */
export function splitReplyState(text: string, final = true): SplitReply {
  const lead = text.trimStart();
  if (!final && lead.length < OPEN.length && OPEN.startsWith(lead)) {
    return { state: null, body: "", pending: true };
  }
  const open = text.indexOf(OPEN);
  if (open < 0) return { state: null, body: text.trim(), pending: false };
  const close = text.indexOf(CLOSE, open + OPEN.length);
  if (close < 0) {
    if (!final && text.slice(0, open).trim() === "")
      return { state: null, body: "", pending: true };
    const rest = `${text.slice(0, open)}${text.slice(open + OPEN.length)}`;
    return { state: null, body: rest.trim(), pending: false };
  }
  const state = parseStateBody(text.slice(open + OPEN.length, close));
  const body = `${text.slice(0, open)}${text.slice(close + CLOSE.length)}`.trim();
  return { state, body, pending: false };
}

/** DB(jsonb)·서버 액션 값 → 상태. 모양이 틀리면 null */
export function toReplyState(raw: unknown): ReplyState | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const o = raw as Record<string, unknown>;
  const str = (v: unknown) => (typeof v === "string" ? clip(v) : null);
  const state: ReplyState = {
    time: str(o.time),
    place: str(o.place),
    mood: str(o.mood),
    thought: str(o.thought),
  };
  return Object.values(state).some((v) => v !== null) ? state : null;
}

/** 프롬프트에 다시 넣는 모양(직전 답의 상태 — 모델이 이어서 쓰게 같은 블록 모양) */
export function formatStateBlock(state: ReplyState): string {
  const lines = REPLY_STATE_FIELDS.filter(([k]) => state[k]).map(([k, l]) => `${l}: ${state[k]}`);
  return `${OPEN}\n${lines.join("\n")}\n${CLOSE}`;
}
