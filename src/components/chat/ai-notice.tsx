import { SparklesIcon } from "lucide-react";

/**
 * AI 생성 표시(M1-12, F-CH-9). 대화 맨 앞(머리 아래)에 한 번 고지한다. 스크롤하면 대화와 함께 올라가 사라진다.
 * AI 기본법(2026-01-22 시행)의 투명성 의무 취지: 이용자가 AI와 대화 중임을 알리고, 결과물이 AI 생성임을 표시한다.
 * 개인 실험이라 법적 의무 대상은 아니지만 실제 서비스 수준으로 넣는다(명세 §10).
 * 검수에서 바뀐 결정: 처음엔 스크롤해도 위에 붙게(sticky) 했으나 계속 따라와 몰입을 해친다 → "채팅 시작 때 고지".
 * 메시지마다 배지도 붙이지 않는다.
 */
export function AiNotice() {
  return (
    <p
      role="note"
      aria-label="AI 생성 안내"
      className="mx-auto flex max-w-full items-center gap-1.5 rounded-full border bg-muted px-3 py-1 text-xs text-muted-foreground"
    >
      <SparklesIcon className="size-3.5 shrink-0" aria-hidden />
      <span>AI가 만든 대화예요. 실제 인물·사실과 다를 수 있어요</span>
    </p>
  );
}
