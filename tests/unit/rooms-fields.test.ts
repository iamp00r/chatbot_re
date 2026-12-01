import { describe, expect, it } from "vitest";

import { displayRoomTitle, normalizeRoomTitle, previewLine } from "@/lib/rooms/fields";

describe("normalizeRoomTitle", () => {
  it("앞뒤 공백을 지우고 줄바꿈은 공백 하나로", () => {
    expect(normalizeRoomTitle("  비 오는\n찻집  ")).toEqual({ ok: true, title: "비 오는 찻집" });
  });
  it("비우면 null(작품 제목으로)", () => {
    expect(normalizeRoomTitle("   ")).toEqual({ ok: true, title: null });
    expect(normalizeRoomTitle(null)).toEqual({ ok: true, title: null });
  });
  it("50자까지(한글·이모지도 한 글자)", () => {
    expect(normalizeRoomTitle("가".repeat(50))).toEqual({ ok: true, title: "가".repeat(50) });
    expect(normalizeRoomTitle("😀".repeat(50)).ok).toBe(true);
    expect(normalizeRoomTitle("가".repeat(51)).ok).toBe(false);
  });
  it("문자열이 아니면 거부", () => {
    expect(normalizeRoomTitle(3).ok).toBe(false);
  });
});

describe("displayRoomTitle", () => {
  it("이름이 없으면 작품 제목", () => {
    expect(displayRoomTitle("내 방", "찻집")).toBe("내 방");
    expect(displayRoomTitle(null, "찻집")).toBe("찻집");
    expect(displayRoomTitle(null, null)).toBe("채팅방");
  });
});

describe("previewLine", () => {
  it("별표를 빼고 한 줄로, 길면 줄임표", () => {
    expect(previewLine("*미소 짓는다*\n어서 오세요.")).toBe("미소 짓는다 어서 오세요.");
    expect(previewLine("가".repeat(70), 60)).toBe(`${"가".repeat(60)}…`);
    expect(previewLine(null)).toBe("");
  });
});
