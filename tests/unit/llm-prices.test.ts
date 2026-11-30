import { describe, expect, it } from "vitest";

import { estimateCostUsd } from "@/lib/llm/prices";

const prices = {
  "google:a": { input: 1, output: 10, cachedInput: 0.1 },
  "google:b": { input: 2, output: 4 },
};

describe("estimateCostUsd", () => {
  it("입력·출력 단가를 100만 토큰 기준으로 곱한다", () => {
    const cost = estimateCostUsd(
      "google:b",
      { inputTokens: 1_000_000, outputTokens: 500_000, cachedTokens: null },
      prices,
    );
    expect(cost).toBeCloseTo(2 + 2);
  });

  it("캐시 적중분은 캐시 단가로 계산한다", () => {
    const cost = estimateCostUsd(
      "google:a",
      { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 400_000 },
      prices,
    );
    expect(cost).toBeCloseTo(0.6 * 1 + 0.4 * 0.1);
  });

  it("캐시 단가가 없으면 입력 단가로 계산한다", () => {
    const cost = estimateCostUsd(
      "google:b",
      { inputTokens: 1_000_000, outputTokens: 0, cachedTokens: 1_000_000 },
      prices,
    );
    expect(cost).toBeCloseTo(2);
  });

  it("토큰 수가 없으면 0으로 본다", () => {
    expect(
      estimateCostUsd(
        "google:a",
        { inputTokens: null, outputTokens: null, cachedTokens: null },
        prices,
      ),
    ).toBe(0);
  });

  it("부동소수점 오차 없이 반올림한다 (검수 때 실제 값)", () => {
    expect(
      estimateCostUsd("google:gemini-3.5-flash-lite", {
        inputTokens: 21,
        outputTokens: 9,
        cachedTokens: 0,
      }),
    ).toBe(0.0000288);
  });

  it("단가표에 없는 모델은 null", () => {
    expect(
      estimateCostUsd("google:zzz", { inputTokens: 1, outputTokens: 1, cachedTokens: 0 }, prices),
    ).toBeNull();
  });

  it("기본 단가표에 기본 후보 모델이 있다", () => {
    expect(
      estimateCostUsd("google:gemini-3.5-flash-lite", {
        inputTokens: 1000,
        outputTokens: 100,
        cachedTokens: 0,
      }),
    ).toBeGreaterThan(0);
  });
});
