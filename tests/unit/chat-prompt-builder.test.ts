import { describe, expect, it } from "vitest";

import {
  buildChatPrompt,
  fillNames,
  MIN_HISTORY_MESSAGES,
  REPLY_LENGTH_HINT,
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

  it("대화가 비어 있으면 넛지만 user 턴으로", () => {
    const { messages } = buildChatPrompt(base({ history: [] }));
    expect(messages).toHaveLength(1);
    expect(messages[0].role).toBe("user");
  });
});

describe("M1-14 프롬프트 튜닝", () => {
  it("규칙: 지문은 평서문·존댓말 금지, 대사 따옴표 금지와 예시, 반복·사용자 정보·사용자 쪽 사실", () => {
    const { instructions } = buildChatPrompt(base());
    expect(instructions).toContain("지문에는 존댓말('-습니다', '-요')을 쓰지 않는다");
    expect(instructions).toContain("대사는 별표 밖에 따옴표 없이 그대로 쓴다");
    expect(instructions).toMatch(/예: \*찻잔을 내려놓고 창밖을 본다\.\* 비는 곧 그칠 겁니다\./);
    expect(instructions).toContain("답마다 되풀이하지 않는다");
    expect(instructions).toContain("리아는 <사용자> 설정을 처음부터 아는 것이 아니다");
    expect(instructions).toContain(
      "하윤에 관한 사실(과거, 물건, 생각)은 하윤가 말한 것과 설정에 있는 것만",
    );
    expect(instructions).toContain("하윤가 머뭇거리거나 말이 없어도 대신 정하지 말고");
    expect(instructions).toContain("길이·전개에 대한 부탁이면 그대로 따른다");
  });

  it("넛지: 형식·길이를 한 번 더, 반복 표현이 없으면 피할 표현 목록은 없다", () => {
    const { messages } = buildChatPrompt(base());
    const tail = String(messages.at(-1)!.content);
    expect(tail).toContain("지문은 '-다'로 끝나는 평서문, 대사는 따옴표 없이");
    expect(tail).toContain(
      `${REPLY_LENGTH_HINT}로 쓰되 하윤가 길이를 따로 부탁했으면 그것을 따른다`,
    );
    expect(tail).not.toContain("최근 답에 자주 나온 표현");
  });

  it("넛지: 화자의 최근 답 3개에서 2번 이상 나온 지문 표현을 피하라고 한다", () => {
    const reply = (seq: number, content: string): PromptMessage => ({
      seq,
      role: "character",
      characterId: RIA,
      content,
    });
    const user = (seq: number, content: string): PromptMessage => ({
      seq,
      role: "user",
      characterId: null,
      content,
    });
    const history = [
      reply(1, "*잉크 자국을 문지른다.* 어서 오세요."), // 창(최근 3개) 밖이라 세지 않는다
      user(2, "안녕하세요."),
      reply(3, "*잉크 자국을 본다. 무표정하게 덧붙인다.* 네."),
      user(4, "차 주세요."),
      reply(5, "*무표정하게 덧붙인다.* 유자차뿐이에요."),
      user(6, "좋아요."),
      reply(7, "*찻잔을 내려놓는다.* 여기요."),
      user(8, "고마워요."),
    ];
    const tail = String(buildChatPrompt(base({ history })).messages.at(-1)!.content);
    expect(tail).toContain(
      '최근 답에 자주 나온 표현("무표정하게 덧붙인다")은 이번에는 쓰지 않는다.',
    );
    expect(tail).not.toContain("잉크 자국을");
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
