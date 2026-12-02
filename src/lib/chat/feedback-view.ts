import { AXIS_LABEL, LEVEL_LABEL, levelOf } from "./explore";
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
  like: "좋아요",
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
      const why = pickedStyleText(e.detail.style);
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
    case "like": {
      const chars = num(e.detail.chars);
      // 좋아요한 답의 특성(첫 답이면 "기본값 답")
      return {
        label,
        text: `캐릭터 답 ${chars === null ? "" : won(chars)}${pickedStyleText(e.detail.style, "")}`,
      };
    }
  }
}

/**
 * 고른 답이 어떤 후보였나(M1-17). 무작위 후보면 그 답의 특성("짧게 · 한 걸음 진행 · 대사 위주"),
 * 첫 답이면 "기본값 답". 고정 순서 시절 기록은 바꾼 특성 이름. 값이 없으면(M1-16 기록) 빈 글
 */
export function pickedStyleText(style: unknown, prefix = "고른 답: "): string {
  if (!style || typeof style !== "object") return "";
  const s = style as Record<string, unknown>;
  if (s.axis === null) return " · 기본값 답";
  if (s.axis !== "random") {
    const label = AXIS_LABEL[s.axis as keyof typeof AXIS_LABEL] ?? String(s.axis);
    return ` · 바꾼 축: ${label}`;
  }
  const parts: string[] = [];
  const f = num(s.lengthFactor);
  if (f !== null && f < 1) parts.push("짧게");
  if (f !== null && f > 1) parts.push("길게");
  for (const axis of ["pace", "dialogue"] as const) {
    const v = num(s[axis]);
    if (v !== null && levelOf(v) !== 0) parts.push(LEVEL_LABEL[axis][levelOf(v)]);
  }
  return parts.length ? ` · ${prefix}${parts.join(" · ")}` : "";
}
