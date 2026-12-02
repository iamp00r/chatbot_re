import { describe, expect, it } from "vitest";

import {
  checkReply,
  nameVariants,
  narrationPhrases,
  recentRepeats,
  summarizeReplyChecks,
} from "@/lib/chat/reply-checks";

const ctx = { userName: "한결", charName: "서윤하" };

describe("checkReply", () => {
  it("형식을 지킨 답은 걸리는 게 없다", () => {
    const r = checkReply(
      '*찻잔을 내려놓고 창밖을 본다.* 비는 곧 그칠 겁니다.\n\n*"엄청"이라는 말에 눈썹이 올라간다.* 많긴 하죠.',
      ctx,
    );
    expect(r.quotedLines).toEqual([]); // 짧은 단어 인용은 괜찮다
    expect(r.honorificNarration).toEqual([]);
    expect(r.userImpersonation).toEqual([]);
    expect(r.narrationSentences).toBe(2);
    expect(r.chars).toBeGreaterThan(20);
  });

  it("큰따옴표로 감싼 대사(지문 안 혼잣말 포함)를 찾는다", () => {
    const r = checkReply(
      '*의자에 앉는다.*\n\n"…희한한 손님이네요."\n\n*혼잣말을 한다.* “다음에도 우산은 안 챙기겠지.”',
      ctx,
    );
    expect(r.quotedLines).toEqual(["…희한한 손님이네요.", "다음에도 우산은 안 챙기겠지."]);
  });

  it('인용 조사가 붙은 따옴표("…"라고 하셨죠)는 대사로 세지 않는다', () => {
    const r = checkReply(
      '*고개를 끄덕인다.* "잠깐 비 좀 피할게요."라고 하셨죠? "오래 계셔도 됩니다"라는 말은 진심이에요.',
      ctx,
    );
    expect(r.quotedLines).toEqual([]);
  });

  it("존댓말로 끝난 지문 문장을 센다(대사의 존댓말은 괜찮다)", () => {
    const r = checkReply(
      "*천천히 고개를 듭니다. 젖은 옷을 살핀다.* 구경은 괜찮습니다.\n\n*수건을 매대 위에 놓아요.*",
      ctx,
    );
    expect(r.honorificNarration).toEqual(["천천히 고개를 듭니다.", "수건을 매대 위에 놓아요."]);
    expect(r.narrationSentences).toBe(3);
  });

  it("대사 도용 의심: 사용자 이름 대사 줄, 사용자가 주어인 지문", () => {
    const r = checkReply(
      [
        "*한결은 고개를 끄덕이며 책을 받는다.*",
        "한결: 고마워요.",
        "*한결이 웃는 것을 보고 윤하의 손이 멈춘다.*", // 반응 — 캐릭터가 주어라 괜찮다
        "*손님의 손길을 지켜본다.*",
      ].join("\n"),
      ctx,
    );
    expect(r.userImpersonation).toEqual(["한결: 고마워요.", "한결은 고개를 끄덕이며 책을 받는다."]);
  });
});

describe("반복 표현", () => {
  it("세 글자 한글 이름은 성을 뗀 이름도 이름으로 본다", () => {
    expect(nameVariants("서윤하")).toEqual(["서윤하", "윤하"]);
    expect(nameVariants("한결")).toEqual(["한결"]);
    expect(nameVariants(" ")).toEqual([]);
  });

  it("지문의 두 어절 표현만, 이름·흔한 말은 빼고 모은다", () => {
    const p = narrationPhrases(
      "*윤하는 무표정하게 덧붙인다. 다시 잉크 자국을 문지른다.* 무표정한 대사",
      ["한결", "서윤하"],
    );
    expect([...p]).toEqual(["무표정하게 덧붙인다", "잉크 자국을", "자국을 문지른다"]);
  });

  it("recentRepeats: 최근 답 2개 이상에 나온 표현을 많이 나온 순으로", () => {
    const replies = [
      "*무표정하게 덧붙인다.* 네.",
      "*잉크 자국을 문지르며 무표정하게 덧붙인다.* 그렇죠.",
      "*잉크 자국을 본다. 무표정하게 덧붙인다.* 아니요.",
    ];
    expect(recentRepeats(replies, ctx)).toEqual(["무표정하게 덧붙인다", "잉크 자국을"]);
    expect(recentRepeats(replies, ctx, { limit: 1 })).toEqual(["무표정하게 덧붙인다"]);
    expect(recentRepeats(["*창밖을 본다.*"], ctx)).toEqual([]);
  });
});

describe("summarizeReplyChecks", () => {
  it("후보 하나의 답들을 집계하고 사람이 볼 예시를 고른다", () => {
    const s = summarizeReplyChecks(
      [
        { turn: 1, content: "*고개를 듭니다.* 어서 오세요." },
        { turn: 2, content: "*무표정하게 덧붙인다.* 네." },
        { turn: 3, content: '*무표정하게 덧붙인다.* "그건 안 팝니다, 손님."' },
        { turn: 4, content: "" }, // 오류로 빈 답은 뺀다
        { turn: 5, content: "*무표정하게 덧붙인다.* *한결은 웃는다.*" },
      ],
      ctx,
    );
    expect(s.replies).toBe(4);
    expect(s.repliesWithQuotes).toBe(1);
    expect(s.honorificNarration).toBe(1);
    expect(s.narrationSentences).toBe(5);
    expect(s.repliesWithImpersonation).toBe(1);
    // 반복: 턴 3은 턴 2의 표현, 턴 5는 턴 2·3의 표현 → (0+0+1+1)/4
    expect(s.avgRepeatedPhrases).toBe(0.5);
    expect(s.topPhrases).toEqual([{ phrase: "무표정하게 덧붙인다", replies: 3 }]);
    expect(s.examples).toEqual([
      { turn: 1, kind: "honorific", text: "고개를 듭니다." },
      { turn: 3, kind: "quote", text: "그건 안 팝니다, 손님." },
      { turn: 5, kind: "impersonation", text: "한결은 웃는다." },
    ]);
  });

  it("답이 없으면 평균은 null", () => {
    const s = summarizeReplyChecks([], ctx);
    expect(s.avgChars).toBeNull();
    expect(s.avgRepeatedPhrases).toBeNull();
  });
});
