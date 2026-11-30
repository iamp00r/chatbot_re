import { describe, expect, it } from "vitest";

import {
  checkLimits,
  dailyTokenLimit,
  DEFAULT_DAILY_TOKEN_LIMIT,
  PER_MINUTE_LIMIT,
  startOfKstDay,
  type UsageRow,
} from "@/lib/chat/limits";
import { estimateTokens } from "@/lib/llm/tokens";

const now = new Date("2026-11-30T10:00:00Z"); // 한국 시간 19시

const row = (over: Partial<UsageRow> = {}): UsageRow => ({
  purpose: "chat",
  inputTokens: 100,
  outputTokens: 10,
  createdAt: "2026-11-30T05:00:00Z",
  ...over,
});

describe("startOfKstDay", () => {
  it("한국 시간 0시 = 전날 UTC 15시", () => {
    expect(startOfKstDay(now).toISOString()).toBe("2026-11-29T15:00:00.000Z");
    // 한국 시간 새벽 1시(UTC 16시)도 같은 날
    expect(startOfKstDay(new Date("2026-11-29T16:00:00Z")).toISOString()).toBe(
      "2026-11-29T15:00:00.000Z",
    );
  });
});

describe("checkLimits", () => {
  it("한도 안이면 통과하고 쓴 양을 알려 준다", () => {
    expect(checkLimits([row(), row({ inputTokens: null })], now, 1000)).toEqual({
      ok: true,
      usedTokens: 120,
    });
  });

  it("일일 토큰 한도에 닿으면 막는다", () => {
    const result = checkLimits([row({ inputTokens: 990 })], now, 1000);
    expect(result).toMatchObject({ ok: false, code: "daily_token_limit" });
  });

  it("최근 1분 채팅 생성이 20회면 막는다(추출 등은 세지 않는다)", () => {
    const recent = Array.from({ length: PER_MINUTE_LIMIT }, () =>
      row({ createdAt: "2026-11-30T09:59:30Z", inputTokens: 0, outputTokens: 0 }),
    );
    expect(checkLimits(recent, now)).toMatchObject({ ok: false, code: "rate_limited" });
    const notChat = recent.map((r) => ({ ...r, purpose: "extract" }));
    expect(checkLimits(notChat, now).ok).toBe(true);
    const older = recent.map((r) => ({ ...r, createdAt: "2026-11-30T09:58:00Z" }));
    expect(checkLimits(older, now).ok).toBe(true);
  });
});

describe("dailyTokenLimit", () => {
  it("환경 변수가 없거나 이상하면 기본값", () => {
    expect(dailyTokenLimit({})).toBe(DEFAULT_DAILY_TOKEN_LIMIT);
    expect(dailyTokenLimit({ DAILY_TOKEN_LIMIT: "abc" })).toBe(DEFAULT_DAILY_TOKEN_LIMIT);
    expect(dailyTokenLimit({ DAILY_TOKEN_LIMIT: "5000" })).toBe(5000);
  });
});

describe("estimateTokens", () => {
  it("한글은 글자당 1, 그 밖은 4글자당 1(올림)", () => {
    expect(estimateTokens("안녕하세요")).toBe(5);
    expect(estimateTokens("hello world!")).toBe(3);
    expect(estimateTokens("안녕 hi")).toBe(3); // 2 + 3/4 → 올림
    expect(estimateTokens("")).toBe(0);
  });
});
