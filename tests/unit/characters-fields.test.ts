import { describe, expect, it } from "vitest";

import {
  CHARACTER_FIELD_KEYS,
  countChars,
  fieldStatus,
  josa,
  readCharacterForm,
  toCharacterRow,
  validateCharacter,
  type CharacterFieldKey,
} from "@/lib/characters/fields";

function values(overrides: Partial<Record<CharacterFieldKey, string>> = {}) {
  const base = Object.fromEntries(CHARACTER_FIELD_KEYS.map((k) => [k, ""])) as Record<
    CharacterFieldKey,
    string
  >;
  return { ...base, name: "리아", exampleDialogues: "{{char}}: 어서 오세요.", ...overrides };
}

describe("캐릭터 입력 검증", () => {
  it("이름과 예시 대화(캐릭터 대사)만 있으면 통과하고, 빈 칸은 null로 저장한다", () => {
    const r = validateCharacter(values());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(toCharacterRow(r.data)).toMatchObject({
      name: "리아",
      speech_style: null,
      tagline: null,
      example_dialogues: "{{char}}: 어서 오세요.",
    });
  });

  it("예시 대화에 캐릭터 대사가 한 줄 이상 있어야 한다(나·내레이션만으로는 안 됨)", () => {
    const msg = "예시 대화에 캐릭터 대사를 한 줄 이상 넣어 주세요.";
    for (const v of [
      "",
      "{{user}}: 안녕",
      "{{user}}: 안녕\n{{narrator}}: 비가 온다.",
      "{{char}}:   ",
    ]) {
      expect(validateCharacter(values({ exampleDialogues: v }))).toEqual({
        ok: false,
        errors: { exampleDialogues: msg },
      });
    }
  });

  it("말투 요약은 선택이다", () => {
    expect(validateCharacter(values({ speechStyle: "" })).ok).toBe(true);
  });

  it("이름은 필수다", () => {
    const r = validateCharacter(values({ name: "" }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.name).toBeDefined();
  });

  it("예시 대화는 2,000자까지 되고 2,001자부터 거절한다", () => {
    // 저장 형식(줄 머리표 "{{char}}: " 10자 포함)으로 센다 — DB check와 같은 값
    const prefix = "{{char}}: ";
    expect(validateCharacter(values({ exampleDialogues: prefix + "가".repeat(1990) })).ok).toBe(
      true,
    );
    const r = validateCharacter(values({ exampleDialogues: prefix + "가".repeat(1991) }));
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.errors.exampleDialogues).toBe("예시 대화는 2,000자 이하로 입력하세요.");
  });

  it("폼이 보내는 \\r\\n 줄바꿈은 1자로 센다(화면 글자 수와 같게)", () => {
    // 1,000줄 × ("가" + 줄바꿈) - 마지막 줄바꿈 = 1,999자. \r\n을 2자로 세면 2,998자가 되어 거절된다.
    const text = "{{char}}: " + Array(995).fill("가").join("\r\n");
    const r = validateCharacter(values({ exampleDialogues: text }));
    expect(r.ok).toBe(true);
    if (r.ok) expect(r.data.exampleDialogues).not.toContain("\r");
  });

  it("글자 수는 코드 포인트 기준(이모지 1개 = 1자, Postgres char_length와 같음)", () => {
    expect(countChars("😀😀")).toBe(2);
    expect("😀😀".length).toBe(4);
    expect(
      validateCharacter(values({ exampleDialogues: "{{char}}: " + "😀".repeat(1990) })).ok,
    ).toBe(true);
  });

  it("한 줄 칸은 줄바꿈·연속 공백을 공백 하나로 정리한다", () => {
    const r = validateCharacter(values({ name: "  리\n  아  " }));
    expect(r.ok && r.data.name).toBe("리 아");
  });

  it("제어 문자는 거절한다(탭·줄바꿈은 허용)", () => {
    expect(validateCharacter(values({ background: "가\t나\n다" })).ok).toBe(true);
    expect(validateCharacter(values({ background: "가\u0007나" })).ok).toBe(false);
  });
});

describe("josa", () => {
  it("받침에 따라 조사를 고른다", () => {
    expect(josa("이름", "을", "를")).toBe("이름을");
    expect(josa("말투", "을", "를")).toBe("말투를");
    expect(josa("반드시 지킬 것", "은", "는")).toBe("반드시 지킬 것은");
  });
});

describe("fieldStatus (화면 글자 수 표시)", () => {
  it("한도 초과와 필수 누락을 알려 준다", () => {
    expect(fieldStatus("exampleDialogues", "{{char}}: " + "가".repeat(1992))).toEqual({
      count: 2002,
      max: 2000,
      over: true,
      missing: false,
    });
    expect(fieldStatus("exampleDialogues", "{{user}}: 안녕").missing).toBe(true);
    expect(fieldStatus("speechStyle", " ").missing).toBe(false);
    expect(fieldStatus("tagline", "").missing).toBe(false);
  });
});

describe("readCharacterForm", () => {
  it("없는 칸과 파일 값은 빈 문자열로 읽는다", () => {
    const fd = new FormData();
    fd.set("name", "리아");
    fd.set("speechStyle", new Blob(["x"]));
    const v = readCharacterForm(fd);
    expect(v.name).toBe("리아");
    expect(v.speechStyle).toBe("");
    expect(v.rules).toBe("");
  });
});
