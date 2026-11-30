import { describe, expect, it } from "vitest";

import {
  hasCharacterLine,
  parseExampleDialogue,
  serializeExampleDialogue,
} from "@/lib/characters/example-dialogue";

describe("예시 대화 형식", () => {
  it("줄 머리표로 나/캐릭터/내레이션을 나눈다", () => {
    expect(
      parseExampleDialogue(
        "{{user}}: 메뉴는요?\n{{narrator}}: 칠판을 가리킨다.\n{{char}}: 딸기우유뿐이에요.",
      ),
    ).toEqual([
      { role: "user", text: "메뉴는요?" },
      { role: "narrator", text: "칠판을 가리킨다." },
      { role: "char", text: "딸기우유뿐이에요." },
    ]);
  });

  it("머리표 없는 줄은 앞 줄에 이어 붙인다(한 줄 안의 줄바꿈)", () => {
    expect(parseExampleDialogue("{{char}}: 첫째 줄\r\n둘째 줄")).toEqual([
      { role: "char", text: "첫째 줄\n둘째 줄" },
    ]);
  });

  it("머리표가 없는 옛 자유 입력은 캐릭터 대사로 본다", () => {
    expect(parseExampleDialogue("안녕하세요")).toEqual([{ role: "char", text: "안녕하세요" }]);
    expect(parseExampleDialogue("")).toEqual([]);
    expect(parseExampleDialogue(null)).toEqual([]);
  });

  it("저장할 때 빈 줄을 빼고, 다시 읽으면 같은 내용이다", () => {
    const lines = [
      { role: "user" as const, text: "  안녕\r\n잘 지냈어? " },
      { role: "narrator" as const, text: "   " },
      { role: "char" as const, text: "*고개를 든다* 왔어요?" },
    ];
    const saved = serializeExampleDialogue(lines);
    expect(saved).toBe("{{user}}: 안녕\n잘 지냈어?\n{{char}}: *고개를 든다* 왔어요?");
    expect(parseExampleDialogue(saved)).toEqual([
      { role: "user", text: "안녕\n잘 지냈어?" },
      { role: "char", text: "*고개를 든다* 왔어요?" },
    ]);
  });

  it("캐릭터 대사가 있는지", () => {
    expect(hasCharacterLine("{{char}}: 네")).toBe(true);
    expect(hasCharacterLine("{{user}}: 네")).toBe(false);
  });
});
