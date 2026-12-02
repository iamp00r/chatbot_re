/**
 * 캐릭터 답 자동 검사 (M1-14). 순수 함수라 DB·LLM 없이 테스트한다.
 * 모델 비교(`/compare`) 결과에서 후보마다 집계해 프롬프트를 고치기 전·후를 같은 잣대로 잰다.
 * 넛지의 "최근에 자주 쓴 표현"(`recentRepeats`)도 여기서 고른다.
 *
 * 형식 약속(플랫폼 규칙): 지문은 *별표* 안에 평서체('-다'), 대사는 별표 밖에 따옴표 없이.
 * 검사는 휴리스틱이다. 특히 "대사 도용 의심"은 사람이 예시를 보고 판단한다.
 */

/** 짧은 단어 인용("엄청"이라는 말에)은 괜찮다. 이보다 길거나 띄어쓰기가 있으면 대사로 본다 */
const QUOTE_MIN_LENGTH = 8;
const QUOTE_RE = /"([^"\n]+)"|“([^”\n]+)”/g;
/** 닫는 따옴표 바로 뒤의 인용 조사 */
const QUOTING_PARTICLE_RE = /^(?:이?라고|이?라는|이?란|하고|고\s)/;

/** 존댓말 문장 끝(지문에서는 쓰지 않는다): 고개를 듭니다 / 놓아요 / 보세요 / 그렇죠 */
const HONORIFIC_END_RE = /(니다|세요|어요|아요|여요|에요|예요|해요|이요|죠|요)$/;

/** 반복 계산에서 뺄 흔한 말(뜻이 아니라 문장을 잇는 말) */
const STOPWORDS = new Set([
  "그리고",
  "하지만",
  "그러다",
  "그러고는",
  "그런데",
  "다시",
  "잠시",
  "조금",
  "아주",
  "이내",
  "있다",
  "없다",
  "한다",
  "된다",
  "않는다",
  "것을",
  "것이",
  "것은",
  "듯이",
  "같은",
]);

export type ReplyCheckContext = {
  userName: string;
  charName: string;
};

export type ReplyCheck = {
  /** 공백 포함 글자 수 */
  chars: number;
  /** 큰따옴표로 감싼 대사(짧은 단어 인용은 뺀다) */
  quotedLines: string[];
  /** 존댓말로 끝난 지문 문장 */
  honorificNarration: string[];
  /** 지문 문장 수(존댓말 비율의 분모) */
  narrationSentences: number;
  /** 사용자의 대사·행동을 대신 쓴 것으로 의심되는 줄·문장 */
  userImpersonation: string[];
};

/** *별표* 안 지문 조각들 */
export function narrationSegments(text: string): string[] {
  return [...text.matchAll(/\*([^*\n]+)\*/g)].map((m) => m[1].trim()).filter(Boolean);
}

function sentences(segment: string): string[] {
  return segment
    .split(/(?<=[.!?…])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** 문장 끝의 문장부호·따옴표를 떼고 끝말을 본다 */
function sentenceEnd(sentence: string): string {
  return sentence.replace(/["'”’)\]\s.!?…~]+$/u, "");
}

/**
 * 이름과 지문에서 부르는 형태: 세 글자 한글 이름은 성을 뗀 이름도("서윤하" → "윤하").
 * 지문은 흔히 성 없이 부른다.
 */
export function nameVariants(name: string): string[] {
  const n = name.trim();
  if (!n) return [];
  return /^\p{Script=Hangul}{3}$/u.test(n) ? [n, n.slice(1)] : [n];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function checkReply(text: string, ctx: ReplyCheckContext): ReplyCheck {
  const quotedLines = [...text.matchAll(QUOTE_RE)]
    // 인용("…"라고 하셨죠, "…"이라는 말에)은 대사가 아니다
    .filter((m) => !QUOTING_PARTICLE_RE.test(text.slice(m.index + m[0].length)))
    .map((m) => (m[1] ?? m[2]).trim())
    .filter((q) => [...q].length >= QUOTE_MIN_LENGTH || /\s/.test(q));

  const narration = narrationSegments(text).flatMap(sentences);
  const honorificNarration = narration.filter((s) => HONORIFIC_END_RE.test(sentenceEnd(s)));

  // 대사 도용 의심:
  //  1) "사용자이름: …" 줄 — 사용자 대사를 대신 씀
  //  2) 지문 문장이 사용자 이름(+조사)으로 시작하고, 그 문장 안에 다른 주어(캐릭터 이름)가 없음
  //     — "한결은 고개를 끄덕인다."는 의심, "한결이 웃는 걸 보고 윤하가 멈춘다."는 반응이라 괜찮다
  const user = nameVariants(ctx.userName).map(escapeRegExp).join("|");
  const char = nameVariants(ctx.charName).map(escapeRegExp).join("|");
  const userImpersonation: string[] = [];
  if (user) {
    const lineRe = new RegExp(`^\\s*(?:${user})\\s*:`);
    for (const line of text.split("\n")) {
      if (lineRe.test(line)) userImpersonation.push(line.trim());
    }
    const subjectRe = new RegExp(`^(?:${user})(?:은|는|이|가|도)\\s`);
    const charRe = char ? new RegExp(char) : null;
    for (const s of narration) {
      if (subjectRe.test(s) && !(charRe && charRe.test(s))) userImpersonation.push(s);
    }
  }

  return {
    chars: [...text].length,
    quotedLines,
    honorificNarration,
    narrationSentences: narration.length,
    userImpersonation,
  };
}

/** 반복을 잴 낱말(어절): 한글이 2자 이상이고, 이름·흔한 말은 뺀다 */
function words(text: string, exclude: Set<string>): string[] {
  return text
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{Script=Hangul}\p{L}\p{N}]/gu, ""))
    .filter((w) => /\p{Script=Hangul}{2,}/u.test(w))
    .filter((w) => !STOPWORDS.has(w) && ![...exclude].some((name) => name && w.startsWith(name)));
}

/** 지문의 두 어절 묶음(표현). "무표정하게 덧붙인다", "잉크 자국을" 같은 것 */
export function narrationPhrases(text: string, exclude: string[] = []): Set<string> {
  const ex = new Set(exclude.flatMap(nameVariants));
  const out = new Set<string>();
  for (const seg of narrationSegments(text)) {
    for (const s of sentences(seg)) {
      const w = words(s, ex);
      for (let i = 0; i + 1 < w.length; i++) out.add(`${w[i]} ${w[i + 1]}`);
    }
  }
  return out;
}

/**
 * 최근 답들에서 2번 이상 나온 지문 표현(많이 나온 순). 넛지가 "이번에는 다른 표현으로"라고 알려 준다.
 * replies는 오래된 것부터.
 */
export function recentRepeats(
  replies: string[],
  ctx: ReplyCheckContext,
  { limit = 5, minCount = 2 }: { limit?: number; minCount?: number } = {},
): string[] {
  const counts = new Map<string, number>();
  for (const r of replies) {
    for (const p of narrationPhrases(r, [ctx.userName, ctx.charName])) {
      counts.set(p, (counts.get(p) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .filter(([, n]) => n >= minCount)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ko"))
    .slice(0, limit)
    .map(([p]) => p);
}

export type RunCheckSummary = {
  replies: number;
  avgChars: number | null;
  /** 큰따옴표 대사가 있는 답 수 */
  repliesWithQuotes: number;
  /** 존댓말 지문 문장 수 / 지문 문장 수 */
  honorificNarration: number;
  narrationSentences: number;
  /** 대사 도용 의심이 있는 답 수 */
  repliesWithImpersonation: number;
  /** 답마다, 바로 앞 2개 답에 이미 나온 지문 표현 수의 평균 */
  avgRepeatedPhrases: number | null;
  /** 답 3개 이상에 나온 표현(많은 순, 최대 5개) */
  topPhrases: { phrase: string; replies: number }[];
  /** 사람이 확인할 예시(종류별 앞의 몇 개) */
  examples: { turn: number; kind: "quote" | "honorific" | "impersonation"; text: string }[];
};

/** 한 대화(후보 하나)의 답 전체를 집계한다. replies는 턴 순서 */
export function summarizeReplyChecks(
  replies: { turn: number; content: string }[],
  ctx: ReplyCheckContext,
  { maxExamples = 3 }: { maxExamples?: number } = {},
): RunCheckSummary {
  const ok = replies.filter((r) => r.content.trim() !== "");
  const checks = ok.map((r) => ({ turn: r.turn, ...checkReply(r.content, ctx) }));
  const phraseSets = ok.map((r) => narrationPhrases(r.content, [ctx.userName, ctx.charName]));

  const repeated = phraseSets.map((set, i) => {
    const before = new Set([...(phraseSets[i - 1] ?? []), ...(phraseSets[i - 2] ?? [])]);
    return [...set].filter((p) => before.has(p)).length;
  });

  const counts = new Map<string, number>();
  for (const set of phraseSets) for (const p of set) counts.set(p, (counts.get(p) ?? 0) + 1);
  const topPhrases = [...counts.entries()]
    .filter(([, n]) => n >= 3)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], "ko"))
    .slice(0, 5)
    .map(([phrase, n]) => ({ phrase, replies: n }));

  const examples: RunCheckSummary["examples"] = [];
  const push = (
    kind: RunCheckSummary["examples"][number]["kind"],
    turn: number,
    list: string[],
  ) => {
    for (const text of list) {
      if (examples.filter((e) => e.kind === kind).length >= maxExamples) return;
      examples.push({ turn, kind, text });
    }
  };
  for (const c of checks) {
    push("impersonation", c.turn, c.userImpersonation);
    push("quote", c.turn, c.quotedLines);
    push("honorific", c.turn, c.honorificNarration);
  }

  const n = checks.length;
  return {
    replies: n,
    avgChars: n ? Math.round(checks.reduce((a, c) => a + c.chars, 0) / n) : null,
    repliesWithQuotes: checks.filter((c) => c.quotedLines.length > 0).length,
    honorificNarration: checks.reduce((a, c) => a + c.honorificNarration.length, 0),
    narrationSentences: checks.reduce((a, c) => a + c.narrationSentences, 0),
    repliesWithImpersonation: checks.filter((c) => c.userImpersonation.length > 0).length,
    avgRepeatedPhrases: n ? Math.round((repeated.reduce((a, b) => a + b, 0) / n) * 10) / 10 : null,
    topPhrases,
    examples,
  };
}
