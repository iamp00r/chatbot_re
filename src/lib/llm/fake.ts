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
  // 다인캐(M3): 연달은 user 턴은 빈 줄로 합쳐진다("도현: …\n\n사용자 말"). 마지막 덩어리만
  const said = text.replace(/\n*\(지시:[^)]*\)\s*$/, "").trim();
  // 넛지·다른 캐릭터 말("도현: …")·서술은 빼고 사용자가 쓴 덩어리만(없으면 마지막 덩어리)
  const all = said.split(/\n\n/).filter((b) => !b.trim().startsWith("(지시:"));
  const mine = all.filter((b) => !/^(\(서술\)|[^\s:]{1,20}: )/.test(b.trim()));
  const blocks = mine.length > 0 ? mine : all;
  return blocks.at(-1)?.trim() ?? "";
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

/**
 * E2E용 가짜 초안 모델(M2.5-2·3). 구조화 출력 이름(`character_draft_v1`·`story_draft_v2`)을 보고 정해진 JSON을 돌려준다.
 * 사용자 설명 첫 줄을 캐릭터 이름·작품 제목 끝에 붙여, 화면이 이번 요청의 결과로 채워졌는지 확인할 수 있게 한다.
 */
export function fakeDraftModel(): LanguageModel {
  return new MockLanguageModelV4({
    provider: "fake",
    modelId: "e2e",
    doGenerate: async ({ prompt, responseFormat }) => {
      const said = lastUserText(prompt as PromptMessage[]);
      const idea = (/<설명>\n([^\n]*)/.exec(said)?.[1] ?? "").trim().slice(0, 10);
      const name = responseFormat?.type === "json" ? responseFormat.name : undefined;
      const object =
        name === "story_draft_v2"
          ? {
              title: `빗소리 찻집 ${idea}`.trim(),
              description: "비 오는 날에만 문을 여는 찻집 이야기.",
              worldSetting: "현대 서울. 골목 끝 찻집은 비 오는 날에만 문을 연다.",
              scenario: "퇴근길 소나기를 피해 찻집에 들어왔다.",
              // 이름을 모르는 가짜라 순서로 맞춰진다(storyDraftToForm)
              relationships: [{ character: "", text: "처음 만난 손님과 주인." }],
              intro: [
                { role: "narrator", character: "", text: "문에 달린 종이 맑게 울린다." },
                { role: "char", character: "", text: "어서 오세요. 비를 많이 맞으셨네요." },
              ],
              tags: ["일상", "#힐링", "일상"],
            }
          : {
              name: `리아 ${idea}`.trim(),
              tagline: "비 오는 날에만 문을 여는 찻집 주인",
              appearance: "단정하게 묶은 갈색 머리, 하얀 앞치마.",
              personality: "느긋하고 다정하다.",
              speechStyle: "부드러운 해요체.",
              background: "할머니의 찻집을 이어받았다.",
              rules: "자신의 과거는 먼저 말하지 않는다.",
              exampleDialogue: [
                { role: "user", text: "오늘 추천 차는 뭐예요?" },
                { role: "narrator", text: "리아가 찻잎 통을 연다." },
                { role: "char", text: "오늘은 유자차예요. 비 오는 날엔 이게 제일이거든요." },
              ],
            };
      return {
        content: [{ type: "text" as const, text: JSON.stringify(object) }],
        finishReason: { unified: "stop" as const, raw: "STOP" },
        usage: {
          inputTokens: { total: 200, noCache: 200, cacheRead: 0, cacheWrite: undefined },
          outputTokens: { total: 120, text: 120, reasoning: undefined },
        },
        warnings: [],
      };
    },
  });
}
