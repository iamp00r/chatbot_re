import type { ReplyState } from "@/lib/chat/reply-state";

/**
 * 상태창(M2-19): 캐릭터 말풍선 위에 시각·장소·기분 한 줄 + 속마음 한 줄.
 * 비어 있는 항목은 빼고, 다 비면 아무것도 그리지 않는다.
 */
export function ReplyStateBar({ state }: { state: ReplyState | null | undefined }) {
  if (!state) return null;
  const facts = [
    ["시각", state.time],
    ["장소", state.place],
    ["기분", state.mood],
  ].filter((f): f is [string, string] => !!f[1]);
  if (!facts.length && !state.thought) return null;
  return (
    <div
      data-testid="reply-state"
      aria-label="상태창"
      className="flex max-w-[85%] flex-col gap-0.5 rounded-md border border-dashed px-2.5 py-1.5 text-xs text-muted-foreground"
    >
      {facts.length > 0 && (
        <div className="flex flex-wrap gap-x-2 gap-y-0.5">
          {facts.map(([label, value]) => (
            <span key={label}>
              <span className="font-medium text-foreground/70">{label}</span> {value}
            </span>
          ))}
        </div>
      )}
      {state.thought && (
        <div>
          <span className="font-medium text-foreground/70">속마음</span>{" "}
          <span className="italic">{state.thought}</span>
        </div>
      )}
    </div>
  );
}
