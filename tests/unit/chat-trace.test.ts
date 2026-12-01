import { describe, expect, it } from "vitest";

import {
  contentToText,
  parseLoggedPrompt,
  toPromptTrace,
  traceToText,
  type GenerationLogRow,
} from "@/lib/chat/trace";

const row = (over: Partial<GenerationLogRow> = {}): GenerationLogRow => ({
  model: "google:gemini-3.5-flash-lite",
  prompt: {
    instructions: "너는 리아다.",
    messages: [
      { role: "user", content: "(대화 시작)" },
      { role: "assistant", content: [{ type: "text", text: "어서 오세요." }] },
      { role: "user", content: "안녕하세요." },
    ],
  },
  input_tokens: 1000,
  output_tokens: 200,
  cached_tokens: 400,
  ttft_ms: 780,
  total_ms: 1300,
  finish_reason: "stop",
  error: null,
  created_at: "2026-12-01T03:00:00.000Z",
  ...over,
});

describe("contentToText", () => {
  it("글자는 그대로, 텍스트 파트는 이어 붙이고 그 밖의 파트는 이름만", () => {
    expect(contentToText("안녕")).toBe("안녕");
    expect(
      contentToText([
        { type: "text", text: "가" },
        { type: "image", image: "…" },
        { type: "text", text: "나" },
      ]),
    ).toBe("가[image]나");
    expect(contentToText(null)).toBe("");
  });
});

describe("parseLoggedPrompt", () => {
  it("지시문과 메시지를 순서대로 꺼낸다", () => {
    expect(parseLoggedPrompt(row().prompt)).toEqual({
      instructions: "너는 리아다.",
      messages: [
        { role: "user", text: "(대화 시작)" },
        { role: "assistant", text: "어서 오세요." },
        { role: "user", text: "안녕하세요." },
      ],
    });
  });

  it("prompt 하나짜리 호출과 빈 지시문", () => {
    expect(parseLoggedPrompt({ instructions: null, prompt: "핑" })).toEqual({
      instructions: null,
      messages: [{ role: "user", text: "핑" }],
    });
  });

  it("모르는 모양이어도 깨지지 않는다", () => {
    expect(parseLoggedPrompt("그냥 글")).toEqual({
      instructions: null,
      messages: [{ role: "user", text: "그냥 글" }],
    });
    expect(parseLoggedPrompt({ messages: [42] }).messages).toEqual([{ role: "?", text: "42" }]);
  });
});

describe("toPromptTrace", () => {
  it("토큰·지연·예상 비용과 입력 근사치를 채운다", () => {
    const t = toPromptTrace(row());
    expect(t).toMatchObject({
      model: "google:gemini-3.5-flash-lite",
      inputTokens: 1000,
      outputTokens: 200,
      cachedTokens: 400,
      ttftMs: 780,
      totalMs: 1300,
      finishReason: "stop",
    });
    // (600×0.3 + 400×0.03 + 200×2.5) / 1e6
    expect(t.estimatedCostUsd).toBeCloseTo(0.000692, 10);
    expect(t.estimatedInputTokens).toBeGreaterThan(0);
  });

  it("중단·오류로 토큰이 없으면 비용도 없다", () => {
    const t = toPromptTrace(
      row({
        input_tokens: null,
        output_tokens: null,
        cached_tokens: null,
        finish_reason: "aborted",
      }),
    );
    expect(t.estimatedCostUsd).toBeNull();
  });

  it("단가표에 없는 모델이면 비용 null", () => {
    expect(toPromptTrace(row({ model: "fake:e2e" })).estimatedCostUsd).toBeNull();
  });
});

describe("traceToText", () => {
  it("역할 머리표를 붙여 한 글로", () => {
    expect(traceToText(toPromptTrace(row()))).toBe(
      "[system]\n너는 리아다.\n\n[user]\n(대화 시작)\n\n[assistant]\n어서 오세요.\n\n[user]\n안녕하세요.",
    );
  });
});
