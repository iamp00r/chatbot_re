import type { LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";

/**
 * `--fake` 시험 실행용 가짜 모델(키·비용 없이 하네스 전체가 도는지 본다). 점수는 의미 없다.
 * - 구조화 호출(추출·채점): 두 스키마를 모두 만족하는 JSON 하나. Zod가 모르는 키는 버린다
 * - 글 호출(채팅·요약): 고정 문장
 */
const STRUCTURED = JSON.stringify({
  reason: "가짜 채점",
  pass: true,
  newNodes: [],
  nodeUpdates: [],
  relations: [],
  memories: [],
  invalidations: [],
});

export function fakeModel(): LanguageModel {
  return new MockLanguageModelV4({
    provider: "fake",
    modelId: "eval",
    doGenerate: async (options) => ({
      content: [
        {
          type: "text",
          text: options.responseFormat?.type === "json" ? STRUCTURED : "*고개를 끄덕인다* 그래.",
        },
      ],
      finishReason: { unified: "stop", raw: "STOP" },
      usage: {
        inputTokens: { total: 100, noCache: 100, cacheRead: undefined, cacheWrite: undefined },
        outputTokens: { total: 20, text: 20, reasoning: undefined },
      },
      warnings: [],
    }),
  });
}
