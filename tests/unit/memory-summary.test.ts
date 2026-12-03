import { describe, expect, it, vi } from "vitest";

import { buildChatPrompt } from "@/lib/chat/prompt-builder";
import {
  buildSummaryPrompt,
  cleanSummary,
  SUMMARY_MAX_CHARS,
} from "@/lib/memory/prompts/summarize";
import { summaryEvery, summaryModelId } from "@/lib/memory/summary";

vi.mock("server-only", () => ({}));

describe("줄거리 요약 프롬프트 (M2-4)", () => {
  it("이전 요약 + 새 대화(시스템 메시지 제외), 데이터는 태그 안", () => {
    const p = buildSummaryPrompt({
      storyTitle: "비 오는 찻집",
      userName: "하준",
      previous: "",
      messages: [
        { seq: 3, speaker: "하준", role: "user", content: "안녕" },
        { seq: 4, speaker: "시스템", role: "system", content: "안내" },
        { seq: 5, speaker: "리아", role: "character", content: "*웃는다* 어서 와" },
      ],
    });
    expect(p.instructions).toContain('사용자는 "하준"');
    expect(p.instructions).toContain("800자를 넘기지 않는다");
    expect(p.prompt).toContain("(아직 없음 — 이야기의 시작)");
    expect(p.prompt).toContain("[3] 하준: 안녕\n[5] 리아: *웃는다* 어서 와");
    expect(p.prompt).not.toContain("안내");
  });

  it("출력 정리: 머리말·코드 블록을 떼고 800자 안에서 문장 끝으로 자른다", () => {
    expect(cleanSummary("새 줄거리: 리아가 웃었다.")).toBe("리아가 웃었다.");
    expect(cleanSummary("```\n리아가 웃었다.\n```")).toBe("리아가 웃었다.");
    const long = "리아와 하준이 찻집에서 이야기를 나누었다. ".repeat(40);
    const out = cleanSummary(long);
    expect([...out].length).toBeLessThanOrEqual(SUMMARY_MAX_CHARS);
    expect(out.endsWith(".")).toBe(true);
  });

  it("20메시지마다(환경 변수로 바꿀 수 있음), 모델은 요약 모델이 없으면 추출 모델", () => {
    expect(summaryEvery({})).toBe(20);
    expect(summaryEvery({ SUMMARY_EVERY: "10" })).toBe(10);
    expect(summaryEvery({ SUMMARY_EVERY: "1" })).toBe(20);
    expect(summaryModelId({ LLM_EXTRACT_MODEL: "google:gemini-3.5-flash-lite" })).toBe(
      "google:gemini-3.5-flash-lite",
    );
    expect(
      summaryModelId({
        LLM_EXTRACT_MODEL: "google:gemini-3.5-flash-lite",
        LLM_SUMMARY_MODEL: "google:gemini-3.5-flash",
      }),
    ).toBe("google:gemini-3.5-flash");
  });
});

describe("프롬프트의 기억 구역 (명세 §8 7·8번)", () => {
  const base = {
    story: { title: "찻집" },
    speaker: { id: "c1", name: "리아" },
    user: { name: "하준" },
    history: [{ seq: 1, role: "user" as const, characterId: null, content: "안녕" }],
  };

  it("줄거리·블록이 없으면 묶음 B 전과 같다", () => {
    const before = buildChatPrompt(base);
    expect(buildChatPrompt({ ...base, memory: { summary: "", block: null } })).toEqual(before);
    expect(before.instructions).not.toContain("<기억>");
  });

  it("있으면 지시문 맨 뒤(변하는 내용)에 <기억>으로", () => {
    const p = buildChatPrompt({
      ...base,
      memory: { summary: "리아와 하준은 처음 만났다.", block: "facts:\n  - [사실·3] x" },
    });
    expect(p.instructions.endsWith("</기억>")).toBe(true);
    expect(p.instructions).toContain("<줄거리>\n리아와 하준은 처음 만났다.\n</줄거리>\nfacts:");
    // 고정 영역(캐릭터)은 기억보다 앞
    expect(p.instructions.indexOf("<캐릭터>")).toBeLessThan(p.instructions.indexOf("<기억>"));
  });
});
