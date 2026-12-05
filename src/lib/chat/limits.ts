/**
 * 생성 API의 사용량 제한 (명세서 §12, §13). 순수 함수라 테스트한다.
 * - 일일 토큰 한도 `DAILY_TOKEN_LIMIT`(기본 2,000,000): 오늘(한국 시간 0시부터) 쓴 입력+출력 토큰 합계
 * - 분당 생성 횟수 20회: 최근 60초 안의 채팅 생성 수(AI 초안은 분당 5회, M2.5-2·3)
 * 넘으면 429. 게이트웨이는 한도를 모르고, 생성 API가 부르기 전에 확인한다.
 */

export const DEFAULT_DAILY_TOKEN_LIMIT = 2_000_000;
export const PER_MINUTE_LIMIT = 20;
export const DRAFT_PER_MINUTE_LIMIT = 5;

export type UsageRow = {
  purpose: string;
  inputTokens: number | null;
  outputTokens: number | null;
  createdAt: string;
};

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 한국 시간 오늘 0시의 UTC 시각 */
export function startOfKstDay(now: Date): Date {
  const kst = now.getTime() + KST_OFFSET_MS;
  return new Date(Math.floor(kst / DAY_MS) * DAY_MS - KST_OFFSET_MS);
}

export function dailyTokenLimit(env: Record<string, string | undefined> = process.env): number {
  const n = Number(env.DAILY_TOKEN_LIMIT);
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_DAILY_TOKEN_LIMIT;
}

export type LimitResult =
  | { ok: true; usedTokens: number }
  | { ok: false; code: "daily_token_limit" | "rate_limited"; message: string };

/**
 * rows: 오늘(한국 시간 0시 이후) 이 사용자의 generation_logs.
 * 일일 토큰은 모든 용도 합계, 분당 횟수는 `rate.purpose` 용도만 센다(기본: 채팅 20회).
 */
export function checkLimits(
  rows: UsageRow[],
  now: Date,
  limit: number = DEFAULT_DAILY_TOKEN_LIMIT,
  rate: { purpose: string; perMinute: number } = { purpose: "chat", perMinute: PER_MINUTE_LIMIT },
): LimitResult {
  const usedTokens = rows.reduce((sum, r) => sum + (r.inputTokens ?? 0) + (r.outputTokens ?? 0), 0);
  if (usedTokens >= limit) {
    return {
      ok: false,
      code: "daily_token_limit",
      message: "오늘 쓸 수 있는 양을 다 썼어요. 내일(한국 시간 0시 이후) 다시 이어 가세요.",
    };
  }
  const minuteAgo = now.getTime() - 60_000;
  const recent = rows.filter(
    (r) => r.purpose === rate.purpose && new Date(r.createdAt).getTime() > minuteAgo,
  ).length;
  if (recent >= rate.perMinute) {
    return {
      ok: false,
      code: "rate_limited",
      message: "너무 빨리 보내고 있어요. 1분쯤 뒤에 다시 보내 주세요.",
    };
  }
  return { ok: true, usedTokens };
}
