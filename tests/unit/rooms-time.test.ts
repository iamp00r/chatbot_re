import { describe, expect, it } from "vitest";

import { formatRoomTime } from "@/lib/rooms/time";

// 기준: 한국 시간 2026-12-01 10:00 (UTC 01:00)
const now = new Date("2026-12-01T01:00:00Z");

describe("formatRoomTime", () => {
  it("오늘(한국 시간)이면 시:분", () => {
    expect(formatRoomTime("2026-12-01T00:05:00Z", now)).toBe("09:05");
  });
  it("UTC로는 어제여도 한국 시간으로 오늘이면 시:분", () => {
    expect(formatRoomTime("2026-11-30T15:30:00Z", now)).toBe("00:30");
  });
  it("올해의 다른 날은 월·일", () => {
    expect(formatRoomTime("2026-11-30T05:00:00Z", now)).toBe("11월 30일");
  });
  it("작년 이전은 연·월·일", () => {
    expect(formatRoomTime("2025-11-30T05:00:00Z", now)).toBe("2025. 11. 30.");
  });
  it("잘못된 값은 빈 글자", () => {
    expect(formatRoomTime("nope", now)).toBe("");
  });
});
