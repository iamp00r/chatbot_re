// @vitest-environment node
/**
 * 성찰(M2-20): 기준 판단, 프롬프트, 출력 정리, 게이트웨이 기록, 채팅 프롬프트의 "지금의 캐릭터"·말투 고정.
 */
import { MockLanguageModelV4 } from "ai/test";
import { describe, expect, it, vi } from "vitest";

import { buildChatPrompt, memorySection, PERSONA_ANCHOR } from "@/lib/chat/prompt-builder";
import type { LogWriter } from "@/lib/llm/log";
import { buildReflectPrompt, cleanReflection } from "@/lib/memory/prompts/reflect";
import type { MemorySource, SourceMemory } from "@/lib/memory/retrieve";

vi.mock("server-only", () => ({}));

const mem = (id: string, importance: number, seq: number): SourceMemory => ({
  id,
  content: `기억 ${id}`,
  kind: "event",
  importance,
  pinned: false,
  storyTime: null,
  sourceSeqs: [seq],
  subjects: ["n2"],
  cues: [],
});

const source = (memories: SourceMemory[]): MemorySource => ({
  summary: "",
  speakerNodeId: "n1",
  userNodeId: "n2",
  nodes: [
    { id: "n1", kind: "character", name: "해온", aliases: [], summary: "", attributes: null },
    { id: "n2", kind: "user", name: "서윤", aliases: [], summary: "", attributes: null },
  ],
  edges: [{ id: "e1", src: "n1", dst: "n2", relation: "친구", description: null, affinity: 40 }],
  memories,
});

const character = { name: "해온", personality: "무뚝뚝함", speechStyle: "반말, 짧게" };

describe("성찰 기준", () => {
  it("마지막 성찰 뒤 기억의 중요도 합이 30을 넘어야 한다", async () => {
    const { reflectionDue, memoriesSince } = await import("@/lib/memory/reflect");
    const s = source([mem("a", 5, 10), mem("b", 5, 20), mem("c", 5, 30)]);
    expect(reflectionDue(s, 0)).toBe(false); // 15
    const more = source([...s.memories, ...["d", "e", "f"].map((id, i) => mem(id, 5, 40 + i))]);
    expect(reflectionDue(more, 0)).toBe(true); // 30
    expect(reflectionDue(more, 30)).toBe(false); // 40~42만 = 15
    expect(memoriesSince(more, 30).map((m) => m.id)).toEqual(["d", "e", "f"]);
  });
});

describe("성찰 프롬프트·정리", () => {
  it("설정·이전 정리·관계·기억을 넣고, 설정은 바꾸지 말라고 한다", () => {
    const p = buildReflectPrompt({
      character,
      userName: "서윤",
      previous: ["해온은 서윤에게 조금 마음을 열었다."],
      memories: [
        { ref: "M1", content: "해온은 서윤에게 바다유리를 줬다", kind: "event", importance: 4 },
      ],
      edges: [{ from: "해온", to: "서윤", relation: "친구", affinity: 40 }],
    });
    expect(p.instructions).toContain("성격·말투는 바뀌지 않는다");
    expect(p.prompt).toContain("말투: 반말, 짧게");
    expect(p.prompt).toContain("- 해온은 서윤에게 조금 마음을 열었다.");
    expect(p.prompt).toContain("해온 → 서윤: 친구 (호감 40)");
    expect(p.prompt).toContain("- M1 [event·4] 해온은 서윤에게 바다유리를 줬다");
  });

  it("근거가 없는 줄은 버리고, 3줄·120자로 자르고, 참조를 id로 바꾼다", () => {
    const refs = new Map([
      ["M1", "id-1"],
      ["M2", "id-2"],
    ]);
    const out = cleanReflection(
      {
        lines: [
          { text: "  첫 줄  ", memoryRefs: ["M1"] },
          { text: "근거 없음", memoryRefs: ["M9"] },
          { text: "가".repeat(200), memoryRefs: ["M2", "M1"] },
          { text: "셋째", memoryRefs: ["M2"] },
          { text: "넷째", memoryRefs: ["M2"] },
        ],
      },
      refs,
    );
    expect(out.lines).toEqual(["첫 줄", "가".repeat(120), "셋째"]);
    expect(out.memoryIds.sort()).toEqual(["id-1", "id-2"]);
  });
});

describe("성찰 생성", () => {
  it("기억을 중요도순으로 넣고, 결과와 근거 위치를 돌려주며 reflect로 기록한다", async () => {
    const { generateReflection } = await import("@/lib/memory/reflect");
    const prompts: string[] = [];
    const model = new MockLanguageModelV4({
      doGenerate: async (options) => {
        prompts.push(JSON.stringify(options.prompt));
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify({
                lines: [
                  { text: "해온은 서윤을 믿게 됐지만 말은 여전히 짧다.", memoryRefs: ["M1"] },
                ],
              }),
            },
          ],
          finishReason: { unified: "stop", raw: "STOP" },
          usage: {
            inputTokens: { total: 10, noCache: 10, cacheRead: undefined, cacheWrite: undefined },
            outputTokens: { total: 5, text: 5, reasoning: undefined },
          },
          warnings: [],
        };
      },
    });
    const logs: { purpose: string }[] = [];
    const logWriter: LogWriter = async (e) => {
      logs.push(e as { purpose: string });
      return null;
    };
    const s = source([mem("low", 2, 50), mem("high", 5, 12)]);
    const r = await generateReflection(
      { ownerId: "o", roomId: "r", model, logWriter },
      s,
      character,
      "서윤",
      null,
    );
    expect(r).toEqual({
      lines: ["해온은 서윤을 믿게 됐지만 말은 여전히 짧다."],
      memoryIds: ["high"], // M1 = 중요도가 가장 높은 기억
      uptoSeq: 50,
    });
    expect(prompts[0]).toContain("M1 [event·5] 기억 high");
    expect(logs[0].purpose).toBe("reflect");
  });
});

describe("채팅 프롬프트의 성찰·말투 고정", () => {
  it("성찰은 기억 칸 맨 앞 <지금의_캐릭터>, 말투 고정은 안내 문장 끝에", () => {
    const sec = memorySection(
      { summary: "줄거리", reflection: ["해온은 서윤을 믿는다."], anchor: true },
      "해온",
    )!;
    expect(sec).toContain(PERSONA_ANCHOR);
    expect(sec.indexOf("<지금의_캐릭터>")).toBeLessThan(sec.indexOf("<줄거리>"));
    expect(sec).toContain("- 해온은 서윤을 믿는다.");
  });

  it("성찰만 있어도 기억 칸을 만들고, 둘 다 없으면 묶음 B와 같다", () => {
    expect(memorySection({ reflection: ["한 줄"] }, "해온")).toContain("<지금의_캐릭터>");
    const base = {
      story: { title: "t" },
      speaker: { id: "c", name: "해온", exampleDialogues: "{{char}}: 응." },
      user: { name: "서윤" },
      history: [{ seq: 1, role: "user" as const, characterId: null, content: "안녕" }],
    };
    expect(buildChatPrompt({ ...base, memory: { summary: "s" } }).instructions).toBe(
      buildChatPrompt({ ...base, memory: { summary: "s", reflection: [], anchor: false } })
        .instructions,
    );
  });
});
