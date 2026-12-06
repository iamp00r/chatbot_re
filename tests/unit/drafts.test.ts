// @vitest-environment node
import { describe, expect, it, vi } from "vitest";

import { validateCharacter } from "@/lib/characters/fields";
import { checkLimits, DRAFT_PER_MINUTE_LIMIT } from "@/lib/chat/limits";
import {
  CHARACTER_DRAFT_SCHEMA_NAME,
  characterDraftPrompt,
  characterDraftSchema,
  characterDraftToForm,
  type CharacterDraft,
} from "@/lib/drafts/character";
import { fitLines, fitText } from "@/lib/drafts/fit";
import {
  STORY_DRAFT_SCHEMA_NAME,
  storyDraftPrompt,
  storyDraftSchema,
  storyDraftToForm,
  type StoryDraft,
} from "@/lib/drafts/story";
import type { GenerationLogEntry } from "@/lib/llm/log";
import { validateStory } from "@/lib/stories/fields";

vi.mock("server-only", () => ({}));
vi.mock("@/lib/db/client", () => ({
  getDb: () => {
    throw new Error("테스트에서 DB에 접근함");
  },
}));

const { generateStructured } = await import("@/lib/llm/gateway");
const { fakeDraftModel } = await import("@/lib/llm/fake");

const CHAR_DRAFT: CharacterDraft = {
  name: "리아",
  tagline: "찻집 주인",
  appearance: "갈색 머리.",
  personality: "다정하다.",
  speechStyle: "해요체.",
  background: "찻집을 이어받았다.",
  rules: "과거는 먼저 말하지 않는다.",
  exampleDialogue: [
    { role: "user", text: "추천 차는요?" },
    { role: "char", text: "유자차예요." },
    { role: "narrator", text: "   " },
  ],
};

describe("fitText", () => {
  it("한도 안이면 그대로(앞뒤 공백만 정리)", () => {
    expect(fitText("  안녕하세요.  ", 10)).toBe("안녕하세요.");
  });
  it("넘으면 마지막 문장 끝에서 자른다", () => {
    expect(fitText("첫 문장이다. 둘째 문장이다. 셋째는 아주 길게 이어진다", 16)).toBe(
      "첫 문장이다. 둘째 문장이다.",
    );
  });
  it("문장 끝이 너무 앞이면 글자로 자른다", () => {
    expect(fitText("짧다. 그리고아주아주아주긴문장", 12)).toBe("짧다. 그리고아주아주아");
  });
  it("한 줄 칸은 줄바꿈·연속 공백을 공백 하나로", () => {
    expect(fitText("리아\n  찻집", 30, { singleLine: true })).toBe("리아 찻집");
  });
});

describe("fitLines", () => {
  it("빈 줄을 버리고 저장 형식으로", () => {
    expect(fitLines(CHAR_DRAFT.exampleDialogue, 2000)).toBe(
      "{{user}}: 추천 차는요?\n{{char}}: 유자차예요.",
    );
  });
  it("한도를 넘으면 뒤 줄부터 뺀다", () => {
    const lines = Array.from({ length: 10 }, (_, i) => ({
      role: "char" as const,
      text: `${i}번째 줄입니다`,
    }));
    const out = fitLines(lines, 60);
    expect(Array.from(out).length).toBeLessThanOrEqual(60);
    expect(out.startsWith("{{char}}: 0번째 줄입니다")).toBe(true);
  });
});

describe("캐릭터 초안 → 폼 (M2.5-2)", () => {
  it("검증을 통과하는 폼 값이 된다", () => {
    const form = characterDraftToForm(CHAR_DRAFT);
    expect(validateCharacter(form).ok).toBe(true);
    expect(form.exampleDialogues).toBe("{{user}}: 추천 차는요?\n{{char}}: 유자차예요.");
  });
  it("모델이 한도를 넘겨도 저장할 수 있게 자른다", () => {
    const form = characterDraftToForm({
      ...CHAR_DRAFT,
      name: "아주아주긴이름".repeat(10),
      appearance: "길다. ".repeat(400),
      exampleDialogue: Array.from({ length: 80 }, () => ({
        role: "char" as const,
        text: "꽤 긴 대사가 계속 이어진다.",
      })),
    });
    expect(validateCharacter(form).ok).toBe(true);
  });
  it("설명은 <설명> 태그 안에 넣는다", () => {
    expect(characterDraftPrompt("  다정한 찻집 주인 ")).toBe("<설명>\n다정한 찻집 주인\n</설명>");
  });
});

const STORY_DRAFT: StoryDraft = {
  title: "비 오는 찻집",
  description: "찻집 이야기.",
  worldSetting: "현대 서울.",
  scenario: "소나기를 피해 들어왔다.",
  relationships: [{ character: "리아", text: "손님과 주인." }],
  intro: [
    { role: "narrator", character: "", text: "종이 울린다." },
    { role: "char", character: "리아", text: "어서 오세요." },
  ],
  tags: ["#일상", "일상", "힐링", "아주아주아주아주아주긴태그이름이다", "a", "b", "c"],
};

describe("작품 초안 → 폼 (M2.5-3)", () => {
  it("검증을 통과하고, 태그는 # 떼기·중복·너무 긴 것 빼기·5개까지", () => {
    const { relationships, ...form } = storyDraftToForm(STORY_DRAFT, ["리아"]);
    expect(form.tags).toBe("일상, 힐링, a, b, c");
    expect(relationships).toEqual(["손님과 주인."]);
    const r = validateStory({
      ...form,
      cast: [
        { characterId: "11111111-1111-4111-8111-111111111111", relationship: relationships[0] },
      ],
      visibility: "private",
    });
    expect(r.ok).toBe(true);
  });
  it("여러 캐릭터(M3-1): 관계·인트로 줄을 이름으로 맞춘다", () => {
    const draft: StoryDraft = {
      ...STORY_DRAFT,
      relationships: [
        { character: "도윤", text: "옆집 이웃." },
        { character: "리아", text: "손님과 주인." },
      ],
      intro: [
        { role: "narrator", character: "", text: "종이 울린다." },
        { role: "char", character: "도윤", text: "또 왔네." },
        { role: "char", character: "리아", text: "어서 오세요." },
        { role: "char", character: "모르는 사람", text: "누구?" },
      ],
    };
    const form = storyDraftToForm(draft, ["리아", "도윤"]);
    expect(form.relationships).toEqual(["손님과 주인.", "옆집 이웃."]);
    expect(form.intro).toBe(
      "{{narrator}}: 종이 울린다.\n{{char2}}: 또 왔네.\n{{char}}: 어서 오세요.\n{{char}}: 누구?",
    );
  });
  it("지시문에는 캐릭터 정보와 설명이 들어간다(빈 칸은 빼고)", () => {
    const p = storyDraftPrompt(
      {
        name: "리아",
        tagline: null,
        appearance: null,
        personality: "다정하다.",
        speechStyle: null,
        background: null,
        exampleDialogues: "{{char}}: 안녕",
      },
      "",
    );
    expect(p).toContain("이름: 리아\n성격: 다정하다.\n예시 대화:\n{{char}}: 안녕");
    expect(p).not.toContain("외형");
    expect(p).toContain("<설명>\n\n</설명>");
  });
});

describe("초안 분당 한도", () => {
  it("초안만 세고, 5회부터 막는다(채팅 기록은 세지 않음)", () => {
    const now = new Date("2026-12-04T10:00:00Z");
    const at = new Date(now.getTime() - 10_000).toISOString();
    const rows = (purpose: string, n: number) =>
      Array.from({ length: n }, () => ({
        purpose,
        inputTokens: 10,
        outputTokens: 10,
        createdAt: at,
      }));
    const rate = { purpose: "draft", perMinute: DRAFT_PER_MINUTE_LIMIT };
    expect(checkLimits([...rows("draft", 4), ...rows("chat", 30)], now, 1e9, rate).ok).toBe(true);
    const r = checkLimits(rows("draft", 5), now, 1e9, rate);
    expect(r.ok).toBe(false);
  });
});

describe("E2E 가짜 초안 모델 + 게이트웨이", () => {
  it("스키마 이름에 맞는 JSON을 돌려주고, draft 용도로 기록된다", async () => {
    const logs: GenerationLogEntry[] = [];
    const ctx = {
      purpose: "chat" as const,
      logPurpose: "draft" as const,
      ownerId: "u1",
      model: fakeDraftModel(),
      modelId: "fake:e2e",
      logWriter: async (e: GenerationLogEntry) => {
        logs.push(e);
        return "log-1";
      },
    };
    const c = await generateStructured(ctx, {
      prompt: characterDraftPrompt("다정한 사장"),
      schema: characterDraftSchema,
      schemaName: CHARACTER_DRAFT_SCHEMA_NAME,
    });
    expect(c.object.name).toBe("리아 다정한 사장");
    const s = await generateStructured(ctx, {
      prompt: "<설명>\n소꿉친구\n</설명>",
      schema: storyDraftSchema,
      schemaName: STORY_DRAFT_SCHEMA_NAME,
    });
    expect(s.object.title).toBe("빗소리 찻집 소꿉친구");
    expect(logs.map((l) => [l.purpose, l.ownerId, l.error])).toEqual([
      ["draft", "u1", null],
      ["draft", "u1", null],
    ]);
  });
});
