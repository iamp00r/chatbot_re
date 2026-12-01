"use client";

import { EllipsisIcon, PencilIcon } from "lucide-react";
import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import type { ChatMessage } from "@/hooks/use-room-stream";
import { checkEdit, editLimit, normalizeEdit } from "@/lib/chat/edit";
import { cn } from "@/lib/utils";

import { ChatAvatar } from "./chat-avatar";
import { Narration } from "./narration";

/**
 * 대화 목록의 메시지 하나 (M1-5~). 말풍선(캐릭터·나) 또는 회색 내레이션.
 * 메시지마다 메뉴(⋯)가 있고, 지금은 "수정"(M1-8)만 있다. 되감기(M1-9)·프롬프트 보기(M1-10)가 여기에 붙는다.
 * 고치는 중에는 말풍선 자리에 입력칸이 열린다(저장·취소, Esc 취소, Ctrl/⌘+Enter 저장).
 */
export function MessageItem({
  message,
  name,
  avatarUrl,
  footer,
  canEdit,
  onEdit,
}: {
  message: ChatMessage;
  name: string;
  avatarUrl: string | null;
  /** 말풍선 아래(마지막 답의 넘기기·다시 생성) */
  footer?: React.ReactNode;
  /** 지금 고칠 수 있는지(저장이 끝난 메시지이고 답을 받는 중이 아님) */
  canEdit: boolean;
  /** 고치기. 실패하면 보여 줄 문구, 성공하면 null */
  onEdit: (content: string) => Promise<string | null>;
}) {
  const [editing, setEditing] = useState(false);
  const status = message.status;
  const isNarration = message.role === "narrator" || message.role === "system";
  const isMe = message.role === "user";
  const label = isNarration ? "내레이션" : `${name}의 메시지`;

  const menu = canEdit && !editing && (
    <MessageMenu label={label}>
      <DropdownMenuItem onSelect={() => setEditing(true)}>
        <PencilIcon />
        수정
      </DropdownMenuItem>
    </MessageMenu>
  );
  const edited = message.editedAt && !editing && (
    <span className="text-xs text-muted-foreground not-italic">수정됨</span>
  );
  const editor = editing && (
    <MessageEditor
      role={message.role}
      initial={message.content}
      onCancel={() => setEditing(false)}
      onSave={async (content) => {
        const problem = await onEdit(content);
        if (!problem) setEditing(false);
        return problem;
      }}
    />
  );

  if (isNarration) {
    return (
      <li className="flex items-start gap-1 text-muted-foreground italic">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          {editor || <Narration text={message.content} />}
          {edited}
        </div>
        {menu}
      </li>
    );
  }

  return (
    <li
      className={cn("flex items-start gap-2", isMe && "flex-row-reverse")}
      aria-busy={status === "waiting" || status === "streaming" || undefined}
    >
      <ChatAvatar url={avatarUrl} name={name} />
      <div className={cn("flex min-w-0 flex-1 flex-col gap-1", isMe ? "items-end" : "items-start")}>
        <div className={cn("flex items-center gap-1", isMe && "flex-row-reverse")}>
          <span className="text-xs text-muted-foreground">{name}</span>
          {edited && <span className="text-xs text-muted-foreground">·</span>}
          {edited}
          {menu}
        </div>
        {editor ||
          (status === "error" ? (
            <p className="max-w-[85%] rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
              답을 받지 못했어요.
            </p>
          ) : (
            <div
              className={cn(
                "max-w-[85%] rounded-lg px-3 py-2",
                isMe ? "bg-primary text-primary-foreground" : "bg-muted",
              )}
            >
              {status === "waiting" ? (
                <span className="text-muted-foreground">입력 중…</span>
              ) : (
                <Narration
                  text={message.content}
                  tone={isMe ? "primary" : "muted"}
                  trailing={
                    status === "streaming" && <span className="ml-0.5 animate-pulse">▍</span>
                  }
                />
              )}
            </div>
          ))}
        {status === "stopped" && !editing && (
          <span className="text-xs text-muted-foreground">중단됨</span>
        )}
        {!editing && footer}
      </div>
    </li>
  );
}

/** 메시지 메뉴(⋯). 항목은 children으로 받는다 */
function MessageMenu({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="size-6 text-muted-foreground"
          aria-label={`${label} 메뉴`}
        >
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">{children}</DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 말풍선 자리에서 고치기 */
function MessageEditor({
  role,
  initial,
  onCancel,
  onSave,
}: {
  role: ChatMessage["role"];
  initial: string;
  onCancel: () => void;
  onSave: (content: string) => Promise<string | null>;
}) {
  const uid = useId();
  const [draft, setDraft] = useState(initial);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const limit = editLimit(role);
  const length = [...normalizeEdit(draft)].length;
  const problem = checkEdit(role, draft);
  const unchanged = normalizeEdit(draft) === normalizeEdit(initial);

  async function save() {
    if (saving) return;
    if (problem) {
      setError(problem);
      return;
    }
    if (unchanged) {
      onCancel();
      return;
    }
    setSaving(true);
    setError(null);
    const failed = await onSave(draft);
    setSaving(false);
    if (failed) setError(failed);
  }

  return (
    <form
      className="flex w-full max-w-[85%] flex-col gap-2 not-italic"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Textarea
        aria-label="메시지 고치기"
        aria-describedby={`${uid}-count`}
        aria-invalid={length > limit || undefined}
        value={draft}
        autoFocus
        rows={Math.min(12, Math.max(3, draft.split("\n").length + 1))}
        className="max-h-[50vh] text-foreground"
        onChange={(e) => {
          setDraft(e.target.value);
          setError(null);
        }}
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.preventDefault();
            onCancel();
          } else if (e.key === "Enter" && (e.ctrlKey || e.metaKey) && !e.nativeEvent.isComposing) {
            e.preventDefault();
            void save();
          }
        }}
      />
      <div className="flex items-center justify-between gap-2">
        <span
          id={`${uid}-count`}
          className={cn(
            "text-xs tabular-nums",
            length > limit ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {length.toLocaleString()} / {limit.toLocaleString()}
        </span>
        <div className="flex gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={onCancel} disabled={saving}>
            취소
          </Button>
          <Button type="submit" size="sm" disabled={saving || length > limit || length === 0}>
            {saving ? "저장 중…" : "저장"}
          </Button>
        </div>
      </div>
      {error && (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      )}
    </form>
  );
}
