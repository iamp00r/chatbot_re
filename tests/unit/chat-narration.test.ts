import { describe, expect, it } from "vitest";

import { parseInline, parseNarration } from "@/lib/chat/narration";

describe("parseInline", () => {
  it("*행동*은 지문, 나머지는 글자", () => {
    expect(parseInline('*고개를 끄덕인다.* "좋아요."')).toEqual([
      { type: "em", children: ["고개를 끄덕인다."] },
      ' "좋아요."',
    ]);
  });

  it("**볼드**와 지문 안의 볼드", () => {
    expect(parseInline("**정말**요?")).toEqual([{ type: "strong", children: ["정말"] }, "요?"]);
    expect(parseInline("*그가 **크게** 웃는다*")).toEqual([
      {
        type: "em",
        children: ["그가 ", { type: "strong", children: ["크게"] }, " 웃는다"],
      },
    ]);
  });

  it("***굵은 지문***", () => {
    expect(parseInline("***멈춰!***")).toEqual([
      { type: "strong", children: [{ type: "em", children: ["멈춰!"] }] },
    ]);
  });

  it("닫히지 않은 별은 글자 그대로(스트리밍 중)", () => {
    expect(parseInline("*문을 열")).toEqual(["*문을 열"]);
    expect(parseInline("**굵")).toEqual(["**굵"]);
    expect(parseInline("*문을 열고* 그리고 *")).toEqual([
      { type: "em", children: ["문을 열고"] },
      " 그리고 *",
    ]);
  });

  it("공백에 붙은 별은 서식이 아니다", () => {
    expect(parseInline("2 * 3 * 4")).toEqual(["2 * 3 * 4"]);
    expect(parseInline("* 별 *")).toEqual(["* 별 *"]);
  });

  it("지문은 여러 줄에 걸칠 수 있다", () => {
    expect(parseInline("*창밖을\n본다*")).toEqual([{ type: "em", children: ["창밖을\n본다"] }]);
  });
});

describe("parseNarration", () => {
  it("문단은 빈 줄로 나뉘고 줄바꿈은 남는다", () => {
    expect(parseNarration("첫 줄\n둘째 줄\n\n새 문단")).toEqual([
      { type: "paragraph", children: ["첫 줄\n둘째 줄"] },
      { type: "paragraph", children: ["새 문단"] },
    ]);
  });

  it("구분선·목록·번호 목록·인용", () => {
    expect(parseNarration("위\n---\n- 하나\n- *둘*\n3. 셋\n4. 넷\n> 인용\n> 이어서")).toEqual([
      { type: "paragraph", children: ["위"] },
      { type: "hr" },
      { type: "ul", items: [["하나"], [{ type: "em", children: ["둘"] }]] },
      { type: "ol", start: 3, items: [["셋"], ["넷"]] },
      { type: "quote", children: ["인용\n이어서"] },
    ]);
  });

  it("허용하지 않은 문법은 글자 그대로", () => {
    const src = [
      "# 제목",
      "[링크](javascript:alert(1))",
      "![이미지](https://example.com/x.png)",
      "| 표 | 칸 |",
      "<img src=x onerror=alert(1)>",
      "`코드`",
    ].join("\n");
    expect(parseNarration(src)).toEqual([{ type: "paragraph", children: [src] }]);
  });

  it("대사 앞의 짧은 줄표는 목록이 아니다", () => {
    expect(parseNarration("-그래.\n--")).toEqual([{ type: "paragraph", children: ["-그래.\n--"] }]);
  });

  it("빈 글", () => {
    expect(parseNarration("")).toEqual([]);
  });
});
