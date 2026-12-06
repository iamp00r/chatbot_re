import { describe, expect, it } from "vitest";

import {
  parseTags,
  readStoryForm,
  hasSceneLine,
  storyFieldStatus,
  tagsStatus,
  toStoryCharacterRows,
  toStoryRow,
  validateStory,
  type StoryFormValues,
} from "@/lib/stories/fields";

const CHAR_ID = "11111111-1111-4111-8111-111111111111";

function values(overrides: Partial<StoryFormValues> = {}): StoryFormValues {
  return {
    title: "비 오는 찻집",
    description: "",
    worldSetting: "",
    scenario: "",
    intro: "{{narrator}}: 문이 열린다.",
    tags: "",
    cast: [{ characterId: CHAR_ID, relationship: "" }],
    visibility: "private",
    ...overrides,
  };
}

describe("작품 입력 검증", () => {
  it("제목·인트로·등장 캐릭터만 있으면 통과하고, 빈 칸은 null로 저장한다", () => {
    const r = validateStory(values());
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(toStoryRow(r.data)).toEqual({
      title: "비 오는 찻집",
      description: null,
      world_setting: null,
      scenario: null,
      intro: "{{narrator}}: 문이 열린다.",
      intro_speaker_id: null,
      tags: [],
      visibility: "private",
    });
  });

  it("세계관·시작 상황은 작품에, 관계는 등장 캐릭터 행에 저장한다", () => {
    const r = validateStory(
      values({
        worldSetting: " 현대 서울 ",
        scenario: "비를 피해 들어왔다",
        cast: [{ characterId: CHAR_ID, relationship: "단골" }],
      }),
    );
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(toStoryRow(r.data)).toMatchObject({
      world_setting: "현대 서울",
      scenario: "비를 피해 들어왔다",
    });
    expect(toStoryRow(r.data)).not.toHaveProperty("relationship");
    expect(toStoryCharacterRows("s1", r.data)).toEqual([
      { story_id: "s1", character_id: CHAR_ID, position: 0, relationship: "단골" },
    ]);
  });

  it("제목·인트로·등장 캐릭터가 없으면 칸별 오류", () => {
    const r = validateStory(values({ title: "  ", intro: "\n", cast: [] }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.title).toBe("제목을 입력하세요.");
    expect(r.errors.intro).toBe("인트로에 내레이션이나 캐릭터 줄을 한 줄 이상 넣어 주세요.");
    expect(r.errors.cast).toBe("등장 캐릭터를 골라 주세요.");
  });

  it("인트로는 줄 단위로 저장하고, 내레이션이나 캐릭터 줄이 있어야 한다", () => {
    const r = validateStory(
      values({
        intro: "{{narrator}}:  종이 울린다. \r\n{{user}}: 안녕하세요\n{{char}}: 어서 오세요",
      }),
    );
    expect(r.ok && r.data.intro).toBe(
      "{{narrator}}: 종이 울린다.\n{{user}}: 안녕하세요\n{{char}}: 어서 오세요",
    );
    // "나"의 줄만 있으면 AI가 이어 갈 장면이 없다
    expect(hasSceneLine("{{user}}: 안녕")).toBe(false);
    const onlyUser = validateStory(values({ intro: "{{user}}: 안녕" }));
    expect(!onlyUser.ok && onlyUser.errors.intro).toBe(
      "인트로에 내레이션이나 캐릭터 줄을 한 줄 이상 넣어 주세요.",
    );
    expect(storyFieldStatus("intro", "{{user}}: 안녕").missing).toBe(true);
  });

  it("관계는 1,000자까지", () => {
    const r = validateStory(
      values({ cast: [{ characterId: CHAR_ID, relationship: "가".repeat(1001) }] }),
    );
    expect(!r.ok && r.errors["relationship.0"]).toBe(
      "나와 캐릭터의 관계는 1,000자 이하로 입력하세요.",
    );
  });

  describe("등장 캐릭터 여럿 (M3-1)", () => {
    const B = "22222222-2222-4222-8222-222222222222";
    const C = "33333333-3333-4333-8333-333333333333";
    const D = "44444444-4444-4444-8444-444444444444";
    const E = "55555555-5555-4555-8555-555555555555";
    const cast = (...ids: string[]) =>
      ids.map((characterId) => ({ characterId, relationship: "" }));

    it("순서대로 position 0, 1, …이고 관계는 캐릭터마다", () => {
      const r = validateStory(
        values({
          cast: [
            { characterId: CHAR_ID, relationship: "단골" },
            { characterId: B, relationship: " 소꿉친구 " },
          ],
          intro: "{{char}}: 어서 와\n{{char2}}: 왔어?",
        }),
      );
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(toStoryCharacterRows("s1", r.data)).toEqual([
        { story_id: "s1", character_id: CHAR_ID, position: 0, relationship: "단골" },
        { story_id: "s1", character_id: B, position: 1, relationship: "소꿉친구" },
      ]);
    });

    it("4명까지, 같은 캐릭터 두 번은 안 됨", () => {
      expect(validateStory(values({ cast: cast(CHAR_ID, B, C, D) })).ok).toBe(true);
      const five = validateStory(values({ cast: cast(CHAR_ID, B, C, D, E) }));
      expect(!five.ok && five.errors.cast).toBe("등장 캐릭터는 4명까지 고를 수 있어요.");
      const dup = validateStory(values({ cast: cast(CHAR_ID, CHAR_ID) }));
      expect(!dup.ok && dup.errors.cast).toBe("같은 캐릭터를 두 번 고를 수 없어요.");
    });

    it("인트로에 없는 순서의 캐릭터 줄이 있으면 거절", () => {
      const r = validateStory(values({ intro: "{{char2}}: 안녕" }));
      expect(!r.ok && r.errors.intro).toContain("뺀 캐릭터의 줄");
      expect(validateStory(values({ cast: cast(CHAR_ID, B), intro: "{{char2}}: 안녕" })).ok).toBe(
        true,
      );
    });

    it("FormData의 characterId·relationship을 같은 순서로 묶는다", () => {
      const fd = new FormData();
      fd.append("characterId", CHAR_ID);
      fd.append("relationship", "단골");
      fd.append("characterId", B);
      fd.append("relationship", "");
      expect(readStoryForm(fd).cast).toEqual([
        { characterId: CHAR_ID, relationship: "단골" },
        { characterId: B, relationship: "" },
      ]);
    });
  });

  it("글자 수 한도(제목 50, 인트로 2,000 — 줄 머리표 포함)를 넘으면 거절", () => {
    expect(validateStory(values({ title: "가".repeat(50) })).ok).toBe(true);
    const r = validateStory(
      values({ title: "가".repeat(51), intro: `{{narrator}}: ${"나".repeat(1987)}` }),
    );
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.title).toBe("제목은 50자 이하로 입력하세요.");
    expect(r.errors.intro).toBe("인트로는 2,000자 이하로 입력하세요.");
  });

  it("공개 범위는 비공개·링크 공유만(전체 공개는 MVP 밖)", () => {
    expect(validateStory(values({ visibility: "unlisted" })).ok).toBe(true);
    const r = validateStory(values({ visibility: "public" }));
    expect(r.ok).toBe(false);
  });

  it("줄바꿈 \\r\\n은 \\n으로 세고, 제목의 연속 공백은 하나로", () => {
    expect(storyFieldStatus("description", "가\r\n나").count).toBe(3);
    const r = validateStory(values({ title: "비  오는\n찻집" }));
    expect(r.ok && r.data.title).toBe("비 오는 찻집");
  });

  it("FormData에서 칸을 꺼낸다(없는 칸은 빈 문자열)", () => {
    const fd = new FormData();
    fd.set("title", "제목");
    expect(readStoryForm(fd)).toMatchObject({ title: "제목", intro: "", visibility: "" });
  });
});

describe("태그", () => {
  it("쉼표·#로 나누고 공백·중복(대소문자 무시)을 정리한다", () => {
    expect(parseTags(" 일상, #힐링 ,, 일상, Cafe, cafe ")).toEqual(["일상", "힐링", "Cafe"]);
  });

  it("6개 이상이거나 15자를 넘는 태그가 있으면 거절", () => {
    expect(tagsStatus("a,b,c,d,e").over).toBe(false);
    expect(tagsStatus("a,b,c,d,e,f").over).toBe(true);
    expect(tagsStatus("가".repeat(16)).tooLong).toBe("가".repeat(16));
    const r = validateStory(values({ tags: "a,b,c,d,e,f" }));
    expect(!r.ok && r.errors.tags).toBe("태그는 5개까지 넣을 수 있어요.");
  });
});
