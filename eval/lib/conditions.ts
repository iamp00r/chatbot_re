import {
  buildChatPrompt,
  type BuiltPrompt,
  type PromptInput,
  type PromptMessage,
} from "@/lib/chat/prompt-builder";
import {
  formatMemoryBlock,
  retrieveMemories,
  type MemorySource,
  type Retrieval,
} from "@/lib/memory/retrieve";

/**
 * 비교 조건 (명세 §11). 대화·캐릭터·프롬프트 버전은 같고, 기억 칸만 다르다.
 * A) 최근 대화만  B) A + 줄거리 요약  C) B + 구조화 기억(인물·관계·기억 검색)
 * M2-20 비교용(평가 v1에서 C의 말투가 흐려져서): CA) C + 말투 고정 한 줄  CR) C + 성찰("지금의 캐릭터")
 * D(known_by 끔, 유출 비교)는 다인캐(M3) 시나리오가 생기면 더한다.
 */
export const CONDITIONS = ["A", "B", "C", "CA", "CR"] as const;
export type Condition = (typeof CONDITIONS)[number];
export const DEFAULT_CONDITIONS: Condition[] = ["A", "B", "C"];

export const CONDITION_LABEL: Record<Condition, string> = {
  A: "A 최근 대화만",
  B: "B + 줄거리",
  C: "C + 구조화 기억",
  CA: "CA = C + 말투 고정",
  CR: "CR = C + 성찰",
};

export type ConditionPrompt = {
  prompt: BuiltPrompt;
  /** C에서 프롬프트에 넣은 기억·관계(로그·리포트용) */
  retrieval: Retrieval | null;
};

/**
 * 문항 하나의 프롬프트. `history`는 대본 전체 + 문항 대사(마지막). 생성 API와 같은 순서로 검색·조립한다
 * (`src/app/api/rooms/[id]/generate/route.ts` 4~5단계). 선호(M1-16)는 기본값 — 평가용 방에는 반응 기록이 없다.
 */
export function buildConditionPrompt(
  condition: Condition,
  base: Omit<PromptInput, "history" | "memory">,
  history: PromptMessage[],
  source: MemorySource | null,
  /** CR에서 넣을 성찰 줄 */
  reflection: string[] = [],
): ConditionPrompt {
  let memory: PromptInput["memory"] = undefined;
  let retrieval: Retrieval | null = null;
  if (condition !== "A" && source) {
    if (condition !== "B") {
      const lastUser = [...history].reverse().find((m) => m.role === "user");
      retrieval = retrieveMemories({
        source,
        recentTexts: history.map((m) => m.content),
        userInput: lastUser?.content ?? "",
        currentSeq: history.at(-1)?.seq ?? 0,
      });
    }
    memory = {
      summary: source.summary,
      block: retrieval ? formatMemoryBlock(retrieval, source, base.speaker.name) : null,
      anchor: condition === "CA",
      reflection: condition === "CR" ? reflection : null,
    };
  }
  return { prompt: buildChatPrompt({ ...base, history, memory }), retrieval };
}
