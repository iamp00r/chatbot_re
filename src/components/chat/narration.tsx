import { Fragment, type ReactNode } from "react";

import { parseNarration, type Inline } from "@/lib/chat/narration";
import { cn } from "@/lib/utils";

/**
 * 서술 형식 메시지 그리기 (M1-6). `parseNarration`의 트리를 React 요소로만 그린다 —
 * `dangerouslySetInnerHTML`을 쓰지 않으므로 글 속의 HTML·링크는 글자로 보인다.
 *
 * tone: 말풍선 배경에 맞춘 지문 색. 캐릭터 말풍선(muted)은 회색, 내 말풍선(primary)은 흐린 글자색.
 * trailing: 마지막 줄 끝에 붙일 것(스트리밍 커서). 마지막 블록 안에 넣어 줄이 바뀌지 않게 한다.
 */
export function Narration({
  text,
  tone = "muted",
  trailing,
  className,
}: {
  text: string;
  tone?: "muted" | "primary";
  trailing?: ReactNode;
  className?: string;
}) {
  const blocks = parseNarration(text);
  const emClass = tone === "primary" ? "text-primary-foreground/70" : "text-muted-foreground";
  const ruleClass = tone === "primary" ? "border-primary-foreground/30" : "border-foreground/15";

  const inline = (nodes: Inline[]) =>
    nodes.map((n, i) =>
      typeof n === "string" ? (
        <Fragment key={i}>{n}</Fragment>
      ) : n.type === "em" ? (
        <em key={i} className={emClass}>
          {inline(n.children)}
        </em>
      ) : (
        <strong key={i} className="font-semibold">
          {inline(n.children)}
        </strong>
      ),
    );

  return (
    <div className={cn("flex flex-col gap-2 break-words whitespace-pre-wrap", className)}>
      {blocks.map((b, i) => {
        const tail = i === blocks.length - 1 ? trailing : null;
        switch (b.type) {
          case "paragraph":
            return (
              <p key={i}>
                {inline(b.children)}
                {tail}
              </p>
            );
          case "hr":
            return (
              <Fragment key={i}>
                <hr className={cn("my-1", ruleClass)} />
                {tail && <p>{tail}</p>}
              </Fragment>
            );
          case "ul":
          case "ol": {
            const List = b.type;
            return (
              <List
                key={i}
                start={b.type === "ol" ? b.start : undefined}
                className={b.type === "ol" ? "list-decimal pl-5" : "list-disc pl-5"}
              >
                {b.items.map((item, j) => (
                  <li key={j}>
                    {inline(item)}
                    {j === b.items.length - 1 && tail}
                  </li>
                ))}
              </List>
            );
          }
          case "quote":
            return (
              <blockquote key={i} className={cn("border-l-2 pl-3 opacity-80", ruleClass)}>
                {inline(b.children)}
                {tail}
              </blockquote>
            );
        }
      })}
      {blocks.length === 0 && trailing && <p>{trailing}</p>}
    </div>
  );
}
