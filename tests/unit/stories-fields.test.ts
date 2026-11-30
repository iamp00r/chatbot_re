import { describe, expect, it } from "vitest";

import {
  parseTags,
  readStoryForm,
  storyFieldStatus,
  tagsStatus,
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
    relationship: "",
    intro: "*문이 열린다*",
    tags: "",
    characterId: CHAR_ID,
    introSpeaker: "narrator",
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
      relationship: null,
      intro: "*문이 열린다*",
      intro_speaker_id: null,
      tags: [],
      visibility: "private",
    });
  });

  it("세계관 / 시작 상황 / 관계를 각각 저장한다", () => {
    const r = validateStory(
      values({ worldSetting: " 현대 서울 ", scenario: "비를 피해 들어왔다", relationship: "단골" }),
    );
    expect(r.ok && toStoryRow(r.data)).toMatchObject({
      world_setting: "현대 서울",
      scenario: "비를 피해 들어왔다",
      relationship: "단골",
    });
  });

  it("제목·인트로·등장 캐릭터가 없으면 칸별 오류", () => {
    const r = validateStory(values({ title: "  ", intro: "\n", characterId: "" }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.title).toBe("제목을 입력하세요.");
    expect(r.errors.intro).toBe("인트로(첫 장면)를 입력하세요.");
    expect(r.errors.characterId).toBe("등장 캐릭터를 골라 주세요.");
  });

  it("인트로 화자가 캐릭터면 intro_speaker_id = 등장 캐릭터", () => {
    const r = validateStory(values({ introSpeaker: "char" }));
    expect(r.ok && toStoryRow(r.data).intro_speaker_id).toBe(CHAR_ID);
  });

  it("글자 수 한도(제목 50, 인트로 1,500)를 넘으면 거절", () => {
    expect(validateStory(values({ title: "가".repeat(50) })).ok).toBe(true);
    const r = validateStory(values({ title: "가".repeat(51), intro: "나".repeat(1501) }));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.errors.title).toBe("제목은 50자 이하로 입력하세요.");
    expect(r.errors.intro).toBe("인트로는 1,500자 이하로 입력하세요.");
  });

  it("공개 범위는 비공개·링크 공유만(전체 공개는 MVP 밖)", () => {
    expect(validateStory(values({ visibility: "unlisted" })).ok).toBe(true);
    const r = validateStory(values({ visibility: "public" }));
    expect(r.ok).toBe(false);
  });

  it("줄바꿈 \\r\\n은 \\n으로 세고, 제목의 연속 공백은 하나로", () => {
    expect(storyFieldStatus("intro", "가\r\n나").count).toBe(3);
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
