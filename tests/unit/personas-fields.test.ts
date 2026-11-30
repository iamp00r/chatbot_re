import { describe, expect, it } from "vitest";

import {
  personaFieldStatus,
  pickDefaultPersona,
  readPersonaForm,
  toPersonaRow,
  validatePersona,
} from "@/lib/personas/fields";

describe("페르소나 입력 검증", () => {
  it("이름은 필수", () => {
    const r = validatePersona({ name: "  ", description: "", isDefault: false });
    expect(r).toEqual({ ok: false, errors: { name: "이름을 입력하세요." } });
  });

  it("이름은 한 줄로 정리하고, 설명은 줄바꿈을 \\n으로 맞춘다", () => {
    const r = validatePersona({ name: " 하\n 윤 ", description: " 가\r\n나 ", isDefault: false });
    expect(r).toEqual({
      ok: true,
      data: { name: "하 윤", description: "가\n나", isDefault: false },
    });
  });

  it("글자 수 한도(이름 30, 설명 1,000)는 코드 포인트 기준", () => {
    expect(validatePersona({ name: "😀".repeat(30), description: "", isDefault: false }).ok).toBe(
      true,
    );
    const r = validatePersona({
      name: "가".repeat(31),
      description: "가".repeat(1001),
      isDefault: false,
    });
    expect(r).toEqual({
      ok: false,
      errors: {
        name: "이름은 30자 이하로 입력하세요.",
        description: "설명은 1,000자 이하로 입력하세요.",
      },
    });
  });

  it("제어 문자는 거른다", () => {
    const r = validatePersona({ name: "하\u0007윤", description: "", isDefault: false });
    expect(r.ok).toBe(false);
  });

  it("화면 상태: 글자 수·초과·빈 필수", () => {
    expect(personaFieldStatus("name", "")).toMatchObject({ count: 0, missing: true });
    expect(personaFieldStatus("name", "가".repeat(31))).toMatchObject({ count: 31, over: true });
    expect(personaFieldStatus("description", "")).toMatchObject({ missing: false });
  });
});

describe("FormData·DB 행", () => {
  it('isDefault는 "1"일 때만 true', () => {
    const fd = new FormData();
    fd.set("name", "하윤");
    expect(readPersonaForm(fd)).toEqual({ name: "하윤", description: "", isDefault: false });
    fd.set("isDefault", "1");
    expect(readPersonaForm(fd).isDefault).toBe(true);
  });

  it("빈 설명은 null, is_default는 true일 때만 보낸다(기본 끄기는 다른 것을 기본으로 골라서)", () => {
    expect(toPersonaRow({ name: "하윤", description: "", isDefault: false })).toEqual({
      name: "하윤",
      description: null,
    });
    expect(toPersonaRow({ name: "하윤", description: "학생", isDefault: true })).toEqual({
      name: "하윤",
      description: "학생",
      is_default: true,
    });
  });
});

describe("채팅방의 기본 페르소나 고르기", () => {
  it("기본 → 없으면 첫 번째 → 없으면 null", () => {
    const a = { id: "a", isDefault: false };
    const b = { id: "b", isDefault: true };
    expect(pickDefaultPersona([a, b])).toBe(b);
    expect(pickDefaultPersona([a])).toBe(a);
    expect(pickDefaultPersona([])).toBeNull();
  });
});
