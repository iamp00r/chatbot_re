import { describe, expect, it } from "vitest";

import { checkEdit, editLimit, normalizeEdit } from "@/lib/chat/edit";

describe("메시지 수정 규칙 (M1-8, DB 함수 edit_message와 같다)", () => {
  it("한도: 내 메시지 2,000자, 캐릭터·내레이션 4,000자", () => {
    expect(editLimit("user")).toBe(2000);
    expect(editLimit("character")).toBe(4000);
    expect(editLimit("narrator")).toBe(4000);
  });

  it("줄바꿈을 \\n으로, 앞뒤 공백 제거", () => {
    expect(normalizeEdit("  안녕\r\n하세요\r ")).toBe("안녕\n하세요");
  });

  it("빈 글·한도 초과는 문구, 괜찮으면 null", () => {
    expect(checkEdit("user", " \n ")).toBe("내용을 입력하세요.");
    expect(checkEdit("user", "가".repeat(2000))).toBeNull();
    expect(checkEdit("user", "가".repeat(2001))).toBe("2,000자까지 쓸 수 있어요.");
    expect(checkEdit("character", "가".repeat(4000))).toBeNull();
    expect(checkEdit("character", "가".repeat(4001))).toBe("4,000자까지 쓸 수 있어요.");
  });

  it("글자 수는 코드 포인트로 센다(이모지 하나 = 한 글자, DB char_length와 같음)", () => {
    expect(checkEdit("user", "😀".repeat(2000))).toBeNull();
  });
});
