import { describe, expect, it } from "vitest";

import { assertProviderKey, getModelId, LlmConfigError, parseModelId } from "@/lib/llm/config";

describe("parseModelId", () => {
  it('"공급사:모델명"을 나눈다', () => {
    expect(parseModelId("google:gemini-3.5-flash-lite")).toEqual({
      provider: "google",
      model: "gemini-3.5-flash-lite",
      id: "google:gemini-3.5-flash-lite",
    });
  });

  it("앞뒤 공백은 무시한다", () => {
    expect(parseModelId("  deepseek:deepseek-v4-flash \n").id).toBe("deepseek:deepseek-v4-flash");
  });

  it("모델명에 콜론이 있어도 첫 콜론에서만 나눈다", () => {
    expect(parseModelId("google:tuned:v2").model).toBe("tuned:v2");
  });

  it.each(["gemini-3.5-flash", ":gemini", "google:", ""])("형식이 틀리면 오류: %j", (value) => {
    expect(() => parseModelId(value)).toThrow(LlmConfigError);
  });

  it("모르는 공급사는 오류", () => {
    expect(() => parseModelId("mistral:large")).toThrow(/지원하지 않는 공급사/);
  });
});

describe("getModelId", () => {
  it("용도별 환경 변수를 읽는다", () => {
    const env = {
      LLM_CHAT_MODEL: "google:gemini-3.5-flash",
      LLM_EXTRACT_MODEL: "google:gemini-3.5-flash-lite",
      LLM_SUMMARY_MODEL: "deepseek:deepseek-v4-flash",
    };
    expect(getModelId("chat", env)).toBe("google:gemini-3.5-flash");
    expect(getModelId("extract", env)).toBe("google:gemini-3.5-flash-lite");
    expect(getModelId("summarize", env)).toBe("deepseek:deepseek-v4-flash");
  });

  it("비어 있으면 변수 이름을 알려 주는 오류", () => {
    expect(() => getModelId("chat", { LLM_CHAT_MODEL: " " })).toThrow(/LLM_CHAT_MODEL/);
  });
});

describe("assertProviderKey", () => {
  it("공급사 키가 있으면 통과", () => {
    expect(() =>
      assertProviderKey("google:x", { GOOGLE_GENERATIVE_AI_API_KEY: "k" }),
    ).not.toThrow();
  });

  it("없으면 키 변수 이름을 알려 주는 오류", () => {
    expect(() => assertProviderKey("deepseek:x", {})).toThrow(/DEEPSEEK_API_KEY/);
    expect(() => assertProviderKey("anthropic:claude-haiku-5-5", {})).toThrow(/ANTHROPIC_API_KEY/);
    expect(() => assertProviderKey("openai:gpt-6-luna", {})).toThrow(/OPENAI_API_KEY/);
  });
});
