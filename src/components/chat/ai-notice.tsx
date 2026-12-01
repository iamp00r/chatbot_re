import { SparklesIcon } from "lucide-react";

/**
 * AI 생성 표시(M1-12, F-CH-9). 채팅 화면 위에 늘 붙어 있다(스크롤해도 `sticky top-0`).
 * AI 기본법(2026-01-22 시행)의 투명성 의무 취지: 이용자가 AI와 대화 중임을 알리고, 결과물이 AI 생성임을 표시한다.
 * 개인 실험이라 법적 의무 대상은 아니지만 실제 서비스 수준으로 넣는다(명세 §10).
 * 메시지마다 배지는 붙이지 않는다 — 상단 상시 표시로 충분하고 대화가 지저분해진다.
 */
export function AiNotice() {
  return (
    <p
      role="note"
      aria-label="AI 생성 안내"
      className="sticky top-0 z-10 -mx-6 flex items-center gap-1.5 border-y bg-muted/95 px-6 py-1.5 text-xs text-muted-foreground backdrop-blur supports-[backdrop-filter]:bg-muted/80"
    >
      <SparklesIcon className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">AI가 만든 대화예요. 실제 인물·사실과 다를 수 있어요</span>
    </p>
  );
}
