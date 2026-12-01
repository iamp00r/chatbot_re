// @vitest-environment node
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";

import type { GenerationLogEntry, LogWriter } from "@/lib/llm/log";

vi.mock("server-only", () => ({}));
// 기본 로그 저장(DB)은 테스트에서 쓰지 않는다. 실수로 불리면 바로 드러나게 한다.
vi.mock("@/lib/db/client", () => ({
  getDb: () => {
    throw new Error("테스트에서 DB에 접근함");
  },
}));

const { generate, generateStructured, stream, errorToText } = await import("@/lib/llm/gateway");

const usage = (input: number, output: number, cacheRead?: number) => ({
  inputTokens: {
    total: input,
    noCache: input - (cacheRead ?? 0),
    cacheRead,
    cacheWrite: undefined,
  },
  outputTokens: { total: output, text: output, reasoning: undefined },
});

function textModel(text: string, u = usage(12, 5, 2)) {
  return new MockLanguageModelV4({
    doGenerate: async () => ({
      content: [{ type: "text", text }],
      finishReason: { unified: "stop", raw: "STOP" },
      usage: u,
      warnings: [],
    }),
  });
}

function streamModel(deltas: string[], opts: { initialDelayInMs?: number } = {}) {
  return new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream({
        initialDelayInMs: opts.initialDelayInMs ?? 0,
        chunkDelayInMs: 0,
        chunks: [
          { type: "text-start", id: "t1" },
          ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t1", delta })),
          { type: "text-end", id: "t1" },
          {
            type: "finish",
            finishReason: { unified: "stop", raw: "STOP" },
            logprobs: undefined,
            usage: usage(30, 7),
          },
        ],
      }),
    }),
  });
}

function failingModel(message: string) {
  return new MockLanguageModelV4({
    doGenerate: async () => {
      throw new Error(message);
    },
    doStream: async () => {
      throw new Error(message);
    },
  });
}

let logs: GenerationLogEntry[];
let writer: LogWriter;

beforeEach(() => {
  logs = [];
  writer = vi.fn(async (entry: GenerationLogEntry) => {
    logs.push(entry);
    return `log-${logs.length}`;
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

const ctx = (over: Record<string, unknown> = {}) => ({
  purpose: "chat" as const,
  modelId: "google:mock",
  logWriter: writer,
  ...over,
});

describe("generate", () => {
  it("텍스트를 돌려주고 토큰·시간·모델을 기록한다", async () => {
    const res = await generate(ctx({ model: textModel("안녕") }), {
      instructions: "짧게 답해",
      prompt: "인사해",
    });

    expect(res.text).toBe("안녕");
    expect(res.metrics).toMatchObject({
      logId: "log-1",
      modelId: "google:mock",
      inputTokens: 12,
      outputTokens: 5,
      cachedTokens: 2,
      ttftMs: null,
      finishReason: "stop",
    });
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({
      purpose: "chat",
      model: "google:mock",
      prompt: { instructions: "짧게 답해", prompt: "인사해" },
      roomId: null,
      messageId: null,
      error: null,
    });
    expect(logs[0].totalMs).toBeGreaterThanOrEqual(0);
  });

  it("방·메시지·주입한 기억 id와 logPurpose를 기록한다", async () => {
    await generate(
      ctx({
        model: textModel("x"),
        purpose: "summarize",
        logPurpose: "test",
        roomId: "r1",
        messageId: "m1",
        injectedMemoryIds: ["mem1"],
        injectedEdgeIds: ["e1"],
      }),
      { messages: [{ role: "user", content: "hi" }] },
    );
    expect(logs[0]).toMatchObject({
      purpose: "test",
      roomId: "r1",
      messageId: "m1",
      injectedMemoryIds: ["mem1"],
      injectedEdgeIds: ["e1"],
      prompt: { instructions: null, messages: [{ role: "user", content: "hi" }] },
    });
  });

  it("공급사 오류도 기록하고 오류를 그대로 던진다", async () => {
    await expect(
      generate(ctx({ model: failingModel("quota exceeded") }), { prompt: "x" }),
    ).rejects.toThrow("quota exceeded");
    expect(logs).toHaveLength(1);
    expect(logs[0].error).toContain("quota exceeded");
    expect(logs[0].inputTokens).toBeNull();
  });

  it("모델 환경 변수가 없어도 실패를 기록하고 던진다", async () => {
    vi.stubEnv("LLM_CHAT_MODEL", "");
    await expect(generate({ purpose: "chat", logWriter: writer }, { prompt: "x" })).rejects.toThrow(
      /LLM_CHAT_MODEL/,
    );
    expect(logs).toHaveLength(1);
    expect(logs[0]).toMatchObject({ model: "(미설정:chat)", totalMs: 0 });
    expect(logs[0].error).toMatch(/LLM_CHAT_MODEL/);
    vi.unstubAllEnvs();
  });

  it("useModel이 있으면 환경 변수 대신 그 모델을 고른다(형식이 틀리면 그 이름으로 실패 기록)", async () => {
    vi.stubEnv("LLM_CHAT_MODEL", "");
    await expect(
      generate(
        {
          purpose: "chat",
          logPurpose: "compare",
          useModel: "mistral:large" as never,
          logWriter: writer,
        },
        { prompt: "x" },
      ),
    ).rejects.toThrow(/mistral/);
    expect(logs[0]).toMatchObject({ model: "mistral:large", purpose: "compare" });
    vi.unstubAllEnvs();
  });

  it("로그 저장이 실패해도 응답은 돌려준다", async () => {
    const broken: LogWriter = async () => {
      throw new Error("db down");
    };
    const res = await generate(ctx({ model: textModel("ok"), logWriter: broken }), {
      prompt: "x",
    });
    expect(res.text).toBe("ok");
    expect(res.metrics.logId).toBeNull();
  });
});

describe("generateStructured", () => {
  const schema = z.object({ mood: z.enum(["좋음", "나쁨"]), score: z.number() });

  it("스키마로 검증한 객체를 돌려주고 스키마 이름을 기록한다", async () => {
    const res = await generateStructured(ctx({ model: textModel('{"mood":"좋음","score":3}') }), {
      prompt: "기분은?",
      schema,
      schemaName: "mood_v1",
    });
    expect(res.object).toEqual({ mood: "좋음", score: 3 });
    expect(logs[0]).toMatchObject({
      prompt: { prompt: "기분은?", schema: "mood_v1" },
      error: null,
    });
  });

  it("스키마에 맞지 않으면 토큰 수와 함께 실패를 기록하고 던진다", async () => {
    await expect(
      generateStructured(ctx({ model: textModel('{"mood":"보통"}', usage(40, 9)) }), {
        prompt: "기분은?",
        schema,
        schemaName: "mood_v1",
      }),
    ).rejects.toThrow();
    expect(logs).toHaveLength(1);
    expect(logs[0].error).not.toBeNull();
    expect(logs[0]).toMatchObject({ inputTokens: 40, outputTokens: 9, finishReason: "stop" });
  });
});

describe("stream", () => {
  it("토큰을 흘려보내고, 끝나면 TTFT·토큰을 한 번 기록한다", async () => {
    const s = await stream(ctx({ model: streamModel(["안", "녕", "하세요"]) }), {
      prompt: "인사해",
    });
    let text = "";
    for await (const delta of s.result.textStream) text += delta;
    const metrics = await s.logged;

    expect(text).toBe("안녕하세요");
    expect(metrics).toMatchObject({
      logId: "log-1",
      inputTokens: 30,
      outputTokens: 7,
      finishReason: "stop",
    });
    expect(metrics.ttftMs).not.toBeNull();
    expect(metrics.ttftMs!).toBeLessThanOrEqual(metrics.totalMs);
    expect(logs).toHaveLength(1);
    expect(logs[0].error).toBeNull();
  });

  it("TTFT는 첫 글자가 오기까지의 시간이다", async () => {
    const s = await stream(ctx({ model: streamModel(["a"], { initialDelayInMs: 60 }) }), {
      prompt: "x",
    });
    await s.result.consumeStream();
    const metrics = await s.logged;
    expect(metrics.ttftMs!).toBeGreaterThanOrEqual(50);
  });

  it("스트림 오류도 기록한다", async () => {
    const s = await stream(ctx({ model: failingModel("server overloaded") }), { prompt: "x" });
    await s.result.consumeStream();
    const metrics = await s.logged;
    expect(metrics.finishReason).toBe("error");
    expect(logs).toHaveLength(1);
    expect(logs[0].error).toContain("server overloaded");
  });

  it("중단(abort)하면 중단으로 기록한다", async () => {
    const controller = new AbortController();
    const s = await stream(ctx({ model: streamModel(["a", "b"], { initialDelayInMs: 200 }) }), {
      prompt: "x",
      abortSignal: controller.signal,
    });
    setTimeout(() => controller.abort(), 10);
    await s.result.consumeStream();
    const metrics = await s.logged;
    expect(metrics.finishReason).toBe("aborted");
    expect(logs).toHaveLength(1);
    expect(logs[0].error).toMatch(/aborted/);
  });
});

describe("stream onSettled (답장 저장 연결)", () => {
  it("끝나면 받은 글 전체로 불리고, 돌려준 id가 로그의 message_id가 된다", async () => {
    const settled: unknown[] = [];
    const s = await stream(
      ctx({ model: streamModel(["안", "녕"]) }),
      { prompt: "x" },
      {
        onSettled: async (outcome) => {
          settled.push(outcome);
          return "msg-1";
        },
      },
    );
    await s.result.consumeStream();
    await s.logged;
    expect(settled).toEqual([{ text: "안녕", finishReason: "stop", error: null }]);
    expect(logs[0].messageId).toBe("msg-1");
  });

  it("중단하면 그때까지 받은 글로 불린다", async () => {
    const controller = new AbortController();
    const model = new MockLanguageModelV4({
      doStream: async () => ({
        stream: simulateReadableStream({
          initialDelayInMs: 0,
          chunkDelayInMs: 30,
          chunks: [
            { type: "text-start", id: "t1" },
            ...["가", "나", "다", "라", "마", "바"].map((delta) => ({
              type: "text-delta" as const,
              id: "t1",
              delta,
            })),
            { type: "text-end", id: "t1" },
          ],
        }),
      }),
    });
    let seen = "";
    const s = await stream(
      ctx({ model }),
      { prompt: "x", abortSignal: controller.signal },
      {
        onSettled: async ({ text, finishReason }) => {
          seen = `${finishReason}:${text}`;
          return null;
        },
      },
    );
    setTimeout(() => controller.abort(), 80);
    await s.result.consumeStream();
    await s.logged;
    expect(seen).toMatch(/^aborted:가.+/);
    expect(seen.length).toBeLessThan("aborted:가나다라마바".length);
    expect(logs[0].messageId).toBeNull();
  });

  it("onSettled가 실패해도 기록은 남기고, message_id는 비운다", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const s = await stream(
      ctx({ model: streamModel(["a"]), messageId: "planned" }),
      { prompt: "x" },
      {
        onSettled: async () => {
          throw new Error("db down");
        },
      },
    );
    await s.result.consumeStream();
    await s.logged;
    expect(logs).toHaveLength(1);
    expect(logs[0].messageId).toBeNull();
    spy.mockRestore();
  });
});

describe("errorToText", () => {
  it("긴 오류는 자른다", () => {
    expect(errorToText(new Error("x".repeat(5000))).length).toBeLessThanOrEqual(2001);
  });
  it("Error가 아닌 값도 문자열로", () => {
    expect(errorToText({ code: 1 })).toBe('{"code":1}');
  });
});
