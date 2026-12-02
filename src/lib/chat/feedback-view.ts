import { AXIS_LABEL, type ExploreAxis } from "./explore";
import type { FeedbackEvent } from "./preferences";

/**
 * "내 취향" 화면에 보일 반응 기록 한 줄(M1-16). 순수 함수라 테스트한다.
 */
export type FeedbackLine = { label: string; text: string };

const KIND_LABEL: Record<FeedbackEvent["kind"], string> = {
  pick: "고른 답",
  edit: "고친 메시지",
  delete: "지운 답",
  rewind: "되감기",
  ooc: "OOC 요청",
};

const ROLE_LABEL: Record<string, string> = {
  user: "내 메시지",
  character: "캐릭터 답",
  narrator: "내레이션",
  system: "안내",
};

function num(v: unknown): number | null {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

const chars = (s: string | null) => [...(s ?? "")].length;
const won = (n: number) => `${n.toLocaleString("ko-KR")}자`;

export function describeFeedback(e: FeedbackEvent): FeedbackLine {
  const label = KIND_LABEL[e.kind];
  switch (e.kind) {
    case "pick": {
      const candidates = Array.isArray(e.detail.candidates) ? e.detail.candidates : [];
      const list = candidates
        .map((c) => num((c as Record<string, unknown>)?.chars))
        .filter((n): n is number => n !== null)
        .map(won)
        .join(" · ");
      const picked = num(e.detail.chars);
      // M1-17: 고른 답이 어느 축을 바꾼 후보였나(첫 답이면 "기본값")
      const style = e.detail.style as Record<string, unknown> | null | undefined;
      const axis = style && typeof style === "object" ? style.axis : undefined;
      const why =
        axis === undefined
          ? ""
          : axis === null
            ? " · 기본값 답"
            : ` · 바꾼 축: ${AXIS_LABEL[axis as ExploreAxis] ?? String(axis)}`;
      return {
        label,
        text: `후보 ${candidates.length}개(${list}) 중 ${picked === null ? "하나" : won(picked)}를 골라 이어 감${why}`,
      };
    }
    case "edit":
      return {
        label,
        text: `${ROLE_LABEL[e.role ?? ""] ?? "메시지"} ${won(chars(e.beforeText))} → ${won(chars(e.afterText))}`,
      };
    case "delete":
      return { label, text: `${ROLE_LABEL[e.role ?? ""] ?? "메시지"} ${won(chars(e.beforeText))}` };
    case "rewind":
      return { label, text: `메시지 ${num(e.detail.removed) ?? 0}개를 지우고 되돌아감` };
    case "ooc":
      return { label, text: `<${e.afterText ?? ""}>` };
  }
}
