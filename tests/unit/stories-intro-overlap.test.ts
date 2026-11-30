import { describe, expect, it } from "vitest";

import { findIntroOverlap } from "@/lib/stories/intro-overlap";

const EXAMPLE = [
  "{{user}}: 여기 메뉴는 뭐가 있어요?",
  "{{char}}: *찻잔을 내려놓으며* 비 오는 날엔 따뜻한 유자차가 제일이에요. 한 잔 드릴까요?",
  "{{narrator}}: 창밖으로 비가 굵어진다.",
  "{{char}}: 네.",
].join("\n");

describe("인트로–예시 대화 겹침 경고", () => {
  it("예시 대화의 한 줄을 거의 그대로 인트로에 쓰면 그 줄을 알려 준다", () => {
    const intro =
      '*문이 열리고 종이 울린다.* "어서 오세요. 비 오는 날엔 따뜻한 유자차가 제일이에요. 한 잔 드릴까요?"';
    const r = findIntroOverlap(intro, EXAMPLE);
    expect(r).not.toBeNull();
    expect(r?.line).toContain("유자차");
    expect(r?.ratio).toBeGreaterThanOrEqual(0.6);
  });

  it("문장부호·띄어쓰기만 다른 것도 잡는다", () => {
    const intro = "비오는날엔 따뜻한유자차가 제일이에요!! 한잔 드릴까요";
    expect(findIntroOverlap(intro, EXAMPLE)).not.toBeNull();
  });

  it("인트로의 줄 머리표는 비교에서 뺀다(내레이션 + 캐릭터 줄)", () => {
    const intro = [
      "{{narrator}}: 문에 달린 종이 울린다.",
      "{{char}}: 비 오는 날엔 따뜻한 유자차가 제일이에요. 한 잔 드릴까요?",
    ].join("\n");
    expect(findIntroOverlap(intro, EXAMPLE)?.line).toContain("유자차");
  });

  it("다른 장면이면 경고하지 않는다", () => {
    const intro = "*늦은 밤, 문 닫을 준비를 하던 그녀가 고개를 든다.* 오늘은 영업 끝났는데요.";
    expect(findIntroOverlap(intro, EXAMPLE)).toBeNull();
  });

  it("짧은 줄(네.)은 우연히 겹쳐도 무시한다", () => {
    expect(findIntroOverlap("네. 그래요.", "{{char}}: 네.")).toBeNull();
  });

  it("인트로나 예시 대화가 비어 있으면 null", () => {
    expect(findIntroOverlap("", EXAMPLE)).toBeNull();
    expect(findIntroOverlap("아무 장면", "")).toBeNull();
    expect(findIntroOverlap("아무 장면", null)).toBeNull();
  });
});
