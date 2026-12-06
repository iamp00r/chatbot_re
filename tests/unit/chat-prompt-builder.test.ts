import { describe, expect, it } from "vitest";

import {
  buildChatPrompt,
  fillNames,
  MIN_HISTORY_MESSAGES,
  CURRENT_PROMPT_VERSION,
  TARGET_REPLY_CHARS,
  selectHistory,
  type PromptInput,
  type PromptMessage,
} from "@/lib/chat/prompt-builder";

const RIA = "11111111-1111-1111-1111-111111111111";
const DOHA = "22222222-2222-2222-2222-222222222222";

function base(overrides: Partial<PromptInput> = {}): PromptInput {
  return {
    story: { title: "비 오는 찻집", worldSetting: "비가 그치지 않는 도시", scenario: null },
    speaker: {
      id: RIA,
      name: "리아",
      personality: "다정하지만 고집이 세다",
      speechStyle: "  ",
      rules: "{{user}}를 손님이라고 부른다",
      exampleDialogues:
        "{{user}}: 메뉴 있어요?\n{{narrator}}: 리아가 칠판을 가리킨다.\n{{char}}: 오늘은 유자차뿐이에요.",
      relationship: "{{user}}는 단골이다",
    },
    user: { name: "하윤", description: "비를 좋아하는 대학생" },
    history: [
      { seq: 1, role: "narrator", characterId: null, content: "문에 달린 종이 울린다." },
      { seq: 2, role: "character", characterId: RIA, content: "어서 오세요." },
      { seq: 3, role: "user", characterId: null, content: "유자차 주세요." },
    ],
    ...overrides,
  };
}

describe("buildChatPrompt", () => {
  it("고정 영역: 플랫폼 규칙 → 작품 → 캐릭터 → 사용자 → 예시 대화 순서, 빈 칸은 뺀다", () => {
    const { instructions } = buildChatPrompt(base());
    // 블록 여는 태그는 줄 끝(규칙 문장 안의 "<사용자> 설정"과 구분)
    const order = ["규칙:", "<작품>\n", "<캐릭터>\n", "<사용자>\n", "<예시_대화>\n"].map((t) =>
      instructions.indexOf(t),
    );
    expect(order.every((i) => i >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    expect(instructions).toContain("세계관: 비가 그치지 않는 도시");
    expect(instructions).not.toContain("시작 상황"); // null
    expect(instructions).not.toContain("말투:"); // 공백뿐
    expect(instructions).not.toContain("<다른_참여자>");
  });

  it("{{user}}·{{char}}를 이름으로 바꾸고, 관계는 화자 기준으로 넣는다", () => {
    const { instructions } = buildChatPrompt(base());
    expect(instructions).toContain("리아와(과) 하윤의 관계: 하윤는 단골이다");
    expect(instructions).toContain("반드시 지킬 것: 하윤를 손님이라고 부른다");
    expect(instructions).not.toContain("{{");
  });

  it("예시 대화는 참고용 표시와 함께 이름·서술로 풀어 넣는다", () => {
    const { instructions } = buildChatPrompt(base());
    expect(instructions).toContain("실제로 일어난 일이 아니다");
    expect(instructions).toContain(
      "하윤: 메뉴 있어요?\n(서술) 리아가 칠판을 가리킨다.\n리아: 오늘은 유자차뿐이에요.",
    );
  });

  it("페르소나 설명이 없으면 이름만", () => {
    const { instructions } = buildChatPrompt(base({ user: { name: "무명씨" } }));
    expect(instructions).toContain("<사용자>\n이름: 무명씨\n</사용자>");
  });

  it("최근 대화: 화자의 말은 assistant, 서술·사용자는 user, user로 시작하고 끝에 넛지", () => {
    const { messages } = buildChatPrompt(base());
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[0].content).toBe("(서술) 문에 달린 종이 울린다.");
    expect(messages[2].content).toMatch(/^유자차 주세요\.\n\n\(지시: 이제 리아의 차례다/);
    expect(messages[2].content).toContain("하윤의 대사·행동은 쓰지 않는다");
  });

  it("대화가 캐릭터 말로 시작하면 앞에 user 턴을 넣고, 같은 쪽이 이어 말하면 합친다", () => {
    const history: PromptMessage[] = [
      { seq: 1, role: "character", characterId: RIA, content: "어서 오세요." },
      { seq: 2, role: "user", characterId: null, content: "안녕하세요." },
      { seq: 3, role: "narrator", characterId: null, content: "비가 거세진다." },
    ];
    const { messages } = buildChatPrompt(base({ history }));
    expect(messages.map((m) => m.role)).toEqual(["user", "assistant", "user"]);
    expect(messages[0].content).toBe("(대화 시작)");
    expect(messages[2].content).toMatch(/^안녕하세요\.\n\n\(서술\) 비가 거세진다\./);
  });

  it("다른 캐릭터의 말은 이름을 붙여 user 쪽으로, 참여자 소개를 넣는다", () => {
    const history: PromptMessage[] = [
      { seq: 1, role: "character", characterId: DOHA, content: "나도 한 잔." },
    ];
    const { instructions, messages } = buildChatPrompt(
      base({ history, others: [{ id: DOHA, name: "도하", tagline: "옆 가게 주인" }] }),
    );
    expect(instructions).toContain("<다른_참여자>\n- 도하: 옆 가게 주인\n</다른_참여자>");
    expect(messages[0].content).toMatch(/^도하: 나도 한 잔\./);
  });

  it("다인캐(M3): 다른 참여자의 외형·말투 한 줄, 자리에 없는 캐릭터, 넛지의 장면 정보", () => {
    const SERA = "33333333-3333-3333-3333-333333333333";
    const { instructions, messages } = buildChatPrompt(
      base({
        others: [
          {
            id: DOHA,
            name: "도하",
            tagline: "옆 가게 주인",
            appearance: "곱슬머리, 큰 키\n늘 앞치마",
            speechStyle: "{{char}}는 반말을 쓴다",
            personality: "들어가면 안 되는 상세 성격",
            inScene: true,
          },
          { id: SERA, name: "세라", inScene: false },
        ],
      }),
    );
    expect(instructions).toContain(
      "<다른_참여자>\n- 도하: 옆 가게 주인\n  외형: 곱슬머리, 큰 키\n  말투: 도하는 반말을 쓴다\n- 세라 (지금 자리에 없다)\n</다른_참여자>",
    );
    expect(instructions).not.toContain("들어가면 안 되는 상세 성격");
    const nudge = String(messages.at(-1)?.content);
    expect(nudge).toContain("지금 장면에는 리아 말고 도하도 있다.");
    expect(nudge).toContain("도하의 대사·행동은 쓰지 않는다.");
    expect(nudge).toContain("세라는 지금 자리에 없다.");
  });

  it("1:1이면 장면 정보를 넣지 않는다(M3 전과 같은 프롬프트)", () => {
    expect(String(buildChatPrompt(base()).messages.at(-1)?.content)).not.toContain("장면에는");
  });

  it("대화가 비어 있으면 넛지만 user 턴으로", () => {
    const { messages } = buildChatPrompt(base({ history: [] }));
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
  });
});

describe("프롬프트 버전 (M1-14)", () => {
  const userMsg = (seq: number, content: string): PromptMessage => ({
    seq,
    role: "user",
    characterId: null,
    content,
  });

  it("기본은 지금 버전(v3)", () => {
    expect(CURRENT_PROMPT_VERSION).toBe("v3");
    expect(buildChatPrompt(base())).toEqual(buildChatPrompt(base({ promptVersion: "v3" })));
  });

  it("v0은 기준선 그대로: 형식 한 줄, OOC는 짧게, 넛지는 2~4문단", () => {
    const { instructions, messages } = buildChatPrompt(base({ promptVersion: "v0" }));
    expect(instructions).toContain(
      "- 형식: 행동·표정·묘사는 *별표*로 감싸고, 대사는 그대로 쓴다. 한국어로 쓴다.",
    );
    expect(instructions).toContain("그때는 캐릭터에서 잠시 나와 짧게 답한다.");
    expect(String(messages.at(-1)!.content)).toMatch(
      /하윤의 대사·행동은 쓰지 않는다\. 2~4문단 안으로\.\)$/,
    );
  });

  it("v1: 지문은 평서문, 대사는 따옴표 없이(기본), 길이는 글자 수만, OOC 부탁은 따른다", () => {
    const { instructions, messages } = buildChatPrompt(base({ promptVersion: "v1" }));
    expect(instructions).toContain(
      "- 형식: 행동·표정·묘사(지문)는 *별표* 안에 현재형 평서문('-다')으로 쓰고, 대사는 별표 밖에 따옴표 없이 쓴다. 한국어로 쓴다.",
    );
    expect(instructions).toContain("길이·전개에 대한 부탁이면 그대로 따른다");
    const tail = String(messages.at(-1)!.content);
    expect(tail).toContain("지문은 '-다'로 끝나는 평서문, 대사는 따옴표 없이.");
    expect(tail).toContain(
      `공백 포함 ${TARGET_REPLY_CHARS}자 안팎으로 쓰되, 하윤가 길이를 따로 부탁했으면`,
    );
    expect(tail).not.toContain("문단");
  });

  it("v2(지금 채팅): v1에서 OOC 규칙만 다르다 — 부탁은 언급 없이 이야기 속에서 반영", () => {
    const v1 = buildChatPrompt(base({ promptVersion: "v1" }));
    const v2 = buildChatPrompt(base({ promptVersion: "v2" }));
    expect(v2.instructions).toContain("알겠다는 말이나 OOC에 대한 언급 없이");
    expect(v2.instructions).toContain("질문이면 캐릭터에서 잠시 나와 짧게 답한다");
    expect(v1.instructions).not.toContain("언급 없이");
    const ooc = /^- 사용자가 < >로 감싼 말은.*$/m;
    expect(v2.instructions.replace(ooc, "")).toBe(v1.instructions.replace(ooc, ""));
    expect(v2.messages).toEqual(v1.messages);
  });

  it("v1: 사용자가 대사를 큰따옴표로 쓰면 그 형식으로 바꾼다", () => {
    const history = [
      userMsg(1, '*문을 연다.* "안녕하세요, 메뉴 있어요?"'),
      userMsg(2, '"유자차 한 잔 주세요."'),
    ];
    const { instructions, messages } = buildChatPrompt(base({ history }));
    expect(instructions).toContain('대사는 큰따옴표("…")로 감싼다');
    expect(String(messages.at(-1)!.content)).toContain("대사는 큰따옴표로.");
    // v0은 감지하지 않는다
    expect(buildChatPrompt(base({ history, promptVersion: "v0" })).instructions).not.toContain(
      "큰따옴표",
    );
  });
});

describe("selectHistory", () => {
  const msg = (seq: number, content: string): PromptMessage => ({
    seq,
    role: "user",
    characterId: null,
    content,
  });

  it("예산 안에서 최근 메시지부터 고른다", () => {
    const history = Array.from({ length: 10 }, (_, i) => msg(i + 1, "가".repeat(100)));
    const { picked, tokens } = selectHistory(history, 550);
    expect(picked.map((m) => m.seq)).toEqual([6, 7, 8, 9, 10]);
    expect(tokens).toBe(500);
  });

  it("예산을 넘어도 최소 4개는 넣는다", () => {
    const history = Array.from({ length: 6 }, (_, i) => msg(i + 1, "가".repeat(1000)));
    const { picked } = selectHistory(history, 100);
    expect(picked).toHaveLength(MIN_HISTORY_MESSAGES);
    expect(picked[0].seq).toBe(3);
  });
});

describe("fillNames", () => {
  it("여러 번 나와도 모두 바꾼다", () => {
    expect(fillNames("{{char}}와 {{user}}, {{user}}", { user: "나", char: "너" })).toBe(
      "너와 나, 나",
    );
  });
});
