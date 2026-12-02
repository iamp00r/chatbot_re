import { describe, expect, it } from "vitest";

import { detectDialogueStyle, FORMAT_WINDOW, type FormatSample } from "@/lib/chat/format-detect";

const names = { user: "한결", char: "서윤하" };
const user = (content: string): FormatSample => ({ role: "user", content });
const char = (content: string, edited = false): FormatSample => ({
  role: "character",
  content,
  edited,
});

describe("detectDialogueStyle (M1-14)", () => {
  it("표본이 없거나 지문뿐이면 기본(따옴표 없음)", () => {
    expect(detectDialogueStyle([], names)).toBe("plain");
    expect(detectDialogueStyle([user("*나는 머뭇거린다.*")], names)).toBe("plain");
  });

  it("사용자가 대사를 큰따옴표로 쓰면 quotes, 그냥 쓰면 plain", () => {
    expect(detectDialogueStyle([user('*웃으며* "고마워요, 정말로요."')], names)).toBe("quotes");
    expect(detectDialogueStyle([user("*웃으며* 고마워요, 정말로요.")], names)).toBe("plain");
  });

  it("인용·OOC·짧은 단어 따옴표는 대사 형식으로 보지 않는다", () => {
    expect(detectDialogueStyle([user('"엄청"이라고 했잖아요.')], names)).toBe("plain");
    expect(detectDialogueStyle([user("<OOC: 다음 답은 짧게>")], names)).toBe("plain");
  });

  it("캐릭터 답은 사용자가 고친 것만, 두 배로 센다", () => {
    const quotedReply = '*고개를 든다.* "어서 오세요, 손님."';
    // 고치지 않은 답(모델이 쓴 것)은 신호가 아니다
    expect(detectDialogueStyle([user("안녕하세요."), char(quotedReply)], names)).toBe("plain");
    // 고친 답 1개(2표) > 사용자 메시지 1개(1표)
    expect(detectDialogueStyle([user("안녕하세요."), char(quotedReply, true)], names)).toBe(
      "quotes",
    );
  });

  it("최근 표본만 본다(예전에 따옴표를 썼어도 요즘 안 쓰면 plain)", () => {
    const old = Array.from({ length: FORMAT_WINDOW }, () => user('"따옴표 대사입니다."'));
    const recent = Array.from({ length: FORMAT_WINDOW }, () => user("따옴표 없는 대사예요."));
    expect(detectDialogueStyle([...old, ...recent], names)).toBe("plain");
  });
});
