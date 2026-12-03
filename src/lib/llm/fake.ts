import "server-only";

import { simulateReadableStream, type LanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";

/**
 * E2E용 가짜 채팅 모델. `E2E_FAKE_LLM=1`일 때만 게이트웨이가 쓴다(`fake-flag.ts`).
 * 실제 공급사를 부르지 않고, 마지막 사용자 말을 받아 정해진 답을 조금씩 흘려보낸다.
 * - 사용자 말에 "길게"가 있으면 아주 천천히 길게 답한다(중단 버튼 테스트용)
 * - "서식"이 있으면 허용·비허용 마크다운이 섞인 답을 한다(서술 형식 표시 테스트용, M1-6)
 * - "다시"가 있으면 부를 때마다 끝에 번호가 붙어 답이 달라진다(재생성 테스트용, M1-7)
 * - 지시문에 상태창 규칙(<상태>, 프롬프트 v3)이 있으면 답 맨 앞에 상태 블록을 쓴다(M2-19). "다시" 답은 기분에도 번호
 * 운영·미리보기 배포에서는 이 환경 변수를 넣지 않는다.
 */
type PromptPart = { type: string; text?: string };
type PromptMessage = { role: string; content: string | PromptPart[] };

function lastUserText(prompt: PromptMessage[]): string {
  const last = [...prompt].reverse().find((m) => m.role === "user");
  if (!last) return "";
  const text =
    typeof last.content === "string"
      ? last.content
      : last.content.map((p) => (p.type === "text" ? (p.text ?? "") : "")).join("");
  // 넛지(지시)는 빼고 사용자가 쓴 말만
  return text.replace(/\n*\(지시:[^)]*\)\s*$/, "").trim();
}

/** 지시문에 상태창 규칙(프롬프트 v3)이 있는가 */
function wantsState(prompt: PromptMessage[]): boolean {
  return prompt.some(
    (m) => m.role === "system" && typeof m.content === "string" && m.content.includes("<상태>"),
  );
}

/** 글자를 n개씩 잘라 조각으로 */
function chunk(text: string, size: number): string[] {
  const chars = [...text];
  const out: string[] = [];
  for (let i = 0; i < chars.length; i += size) out.push(chars.slice(i, i + size).join(""));
  return out;
}

const FORMAT_REPLY = [
  '*찻잔을 내려놓는다.* "오늘의 **추천**은요."',
  "---",
  "- 유자차",
  "- 생강차",
  "1. 따뜻하게",
  "> 비가 그치면 문을 닫아요.",
  "# 제목 아님 [링크](https://example.com) <b>굵게 아님</b> ![그림](https://example.com/x.png)",
].join("\n");

/** "다시" 답에 붙이는 번호(서버 프로세스 안에서 계속 늘어난다) */
let retake = 0;

export function fakeChatModel(): LanguageModel {
  return new MockLanguageModelV4({
    provider: "fake",
    modelId: "e2e",
    doStream: async ({ prompt }) => {
      const said = lastUserText(prompt as PromptMessage[]);
      const slow = said.includes("길게");
      const again = said.includes("다시");
      const body = slow
        ? `*천천히 찻잔을 내려놓는다.* ${"이야기가 길어질 것 같네요. ".repeat(40)}`
        : said.includes("서식")
          ? FORMAT_REPLY
          : again
            ? `*고개를 갸웃한다.* 이번 답은 ${++retake}번째예요.`
            : `*고개를 끄덕인다.* "${said}"라고 하셨죠? 천천히 말씀해 주세요.`;
      const reply = wantsState(prompt as PromptMessage[])
        ? `<상태>\n시각: 비 오는 저녁\n장소: 찻집 창가\n기분: ${again ? `${retake}번째 고민` : "차분함"}\n속마음: 비가 그치기 전에 한마디 더 듣고 싶다\n</상태>\n\n${body}`
        : body;
      const deltas = chunk(reply, slow ? 4 : 3);
      return {
        stream: simulateReadableStream({
          initialDelayInMs: 50,
          chunkDelayInMs: slow ? 150 : 15,
          chunks: [
            { type: "stream-start" as const, warnings: [] },
            { type: "text-start" as const, id: "t1" },
            ...deltas.map((delta) => ({ type: "text-delta" as const, id: "t1", delta })),
            { type: "text-end" as const, id: "t1" },
            {
              type: "finish" as const,
              finishReason: { unified: "stop" as const, raw: "STOP" },
              usage: {
                inputTokens: { total: 100, noCache: 100, cacheRead: 0, cacheWrite: undefined },
                outputTokens: { total: deltas.length, text: deltas.length, reasoning: undefined },
              },
            },
          ],
        }),
      };
    },
  });
}
