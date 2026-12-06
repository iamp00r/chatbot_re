"use client";

import {
  BookmarkIcon,
  EllipsisVerticalIcon,
  GitBranchIcon,
  PencilIcon,
  ScrollTextIcon,
  ThumbsUpIcon,
  Trash2Icon,
  Undo2Icon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useId, useState } from "react";

import { forkRoomAt } from "@/app/rooms/memory-actions";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Textarea } from "@/components/ui/textarea";
import { variantsOf, type ChatMessage } from "@/hooks/use-room-stream";
import { checkEdit, editLimit, normalizeEdit } from "@/lib/chat/edit";
import { splitReplyState } from "@/lib/chat/reply-state";
import { cn } from "@/lib/utils";

import { ChatAvatar } from "./chat-avatar";
import { Narration } from "./narration";
import { PromptInspector } from "./prompt-inspector";
import { ReplyStateBar } from "./reply-state-bar";

/**
 * 도구 줄 버튼 글자. 좁은 화면(휴대폰)에서는 아이콘만 보이고 글자는 스크린 리더용으로 남는다(sm 이상에서 보임)
 * — 넘기기·다시 생성·수정·삭제가 한 줄에 들어가게.
 */
export function ToolLabel({ children }: { children: React.ReactNode }) {
  return <span className="sr-only sm:not-sr-only">{children}</span>;
}

/** 도구 줄 버튼(작게) */
export const TOOL_BUTTON =
  "h-7 gap-1 px-2 text-xs has-[>svg]:px-2 [&_svg:not([class*='size-'])]:size-3.5";

/**
 * 대화 목록의 메시지 하나 (M1-5~). 말풍선(캐릭터·나) 또는 회색 내레이션.
 *
 * 메시지 도구(M1-8, 검수 2회로 정함):
 * - **마지막 메시지**: 말풍선 아래 도구 줄이 늘 보인다 — 마지막 캐릭터 답이면 후보 넘기기·다시 생성(M1-7)과 수정·삭제.
 * - **그 위의 메시지**: 말풍선 옆 ⋮ 버튼 → 수정·여기로 되감기(M1-9)·삭제 메뉴.
 *   (호버·탭으로 도구 줄을 여는 방식은 불편하다는 검수 의견)
 * 고치는 중에는 말풍선 자리에 입력칸이 열린다(저장·취소, Esc 취소, Ctrl/⌘+Enter 저장). 고쳤다는 표시는 남기지 않는다.
 * 삭제는 지금 보이는 답 하나만(다시 생성한 다른 답은 남는다).
 * 모델이 만든 캐릭터 답에는 "프롬프트 보기"(M1-10)와 "좋아요"(M1-18)도 같은 자리(도구 줄·⋮ 메뉴)에 있다.
 */
export function MessageItem({
  message,
  name,
  avatarUrl,
  isLast,
  canAct,
  variantTools,
  onEdit,
  onDelete,
  laterCount,
  onRewind,
  roomId,
  canInspect = false,
  liked = false,
  onLike,
  showState = true,
  bookmarked = false,
  onBookmark,
}: {
  message: ChatMessage;
  name: string;
  avatarUrl: string | null;
  /** 마지막 메시지면 말풍선 아래 도구 줄, 아니면 말풍선 옆 ⋮ 메뉴 */
  isLast: boolean;
  /** 지금 고치거나 지울 수 있는지(저장이 끝난 메시지이고 답을 받는 중이 아님) */
  canAct: boolean;
  /** 마지막 캐릭터 답의 후보 넘기기·다시 생성(M1-7) */
  variantTools?: React.ReactNode;
  /** 고치기. 실패하면 보여 줄 문구, 성공하면 null */
  onEdit: (content: string) => Promise<string | null>;
  /** 지우기. 실패하면 보여 줄 문구, 성공하면 null */
  onDelete: () => Promise<string | null>;
  /** 이 메시지 뒤에 있는 메시지 수(되감기 확인 창에 보여 준다) */
  laterCount: number;
  /** 여기로 되감기(M1-9). 실패하면 보여 줄 문구, 성공하면 null */
  onRewind: () => Promise<string | null>;
  roomId: string;
  /** 모델이 만든 캐릭터 답(인트로 제외)이면 "프롬프트 보기"(M1-10)와 "좋아요"(M1-18) */
  canInspect?: boolean;
  /** 좋아요한 답인가(M1-18) */
  liked?: boolean;
  /** 좋아요 누르기·취소. 실패하면 보여 줄 문구, 성공하면 null */
  onLike?: () => Promise<string | null>;
  /** 상태창(M2-19)을 말풍선 위에 보일지(채팅 ⋮에서 숨김) */
  showState?: boolean;
  /** 책갈피를 달았는가 */
  bookmarked?: boolean;
  /** 책갈피 달기·빼기(이 브라우저에 저장) */
  onBookmark?: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [actionError, setActionError] = useState<string | null>(null);
  const [inspecting, setInspecting] = useState(false);
  const [forking, setForking] = useState(false);
  const router = useRouter();
  const inspectable = canInspect && canAct;
  const likeable = inspectable && !!onLike;

  async function like() {
    setActionError(null);
    const failed = await onLike?.();
    if (failed) setActionError(failed);
  }
  const status = message.status;
  const isNarration = message.role === "narrator" || message.role === "system";
  const isMe = message.role === "user";
  const label = isNarration ? "내레이션" : `${name}의 메시지`;
  // 상태창(M2-19): 받는 중에는 모델이 보낸 글에서 <상태> 블록을 떼어 보이고, 블록을 다 받기 전엔 본문을 기다린다
  const live =
    message.role === "character" && status === "streaming"
      ? splitReplyState(message.content, false)
      : null;
  const bodyText = live ? live.body : message.content;
  const replyState = live ? live.state : (message.state ?? null);
  const waitingBody = status === "waiting" || (live !== null && bodyText === "");

  function startEdit() {
    setActionError(null);
    setEditing(true);
  }

  async function remove() {
    const others = variantsOf(message).length - 1;
    const question =
      others > 0
        ? "지금 보이는 답을 지울까요? 다시 생성한 다른 답은 남아요."
        : "이 메시지를 지울까요?";
    if (!window.confirm(question)) return;
    setDeleting(true);
    setActionError(null);
    const failed = await onDelete();
    // 성공하면 이 항목이 바뀌거나(남은 답) 목록에서 빠진다
    setDeleting(false);
    if (failed) setActionError(failed);
  }

  async function rewind() {
    if (!window.confirm(`이 메시지 뒤의 메시지 ${laterCount}개가 사라져요. 여기로 되감을까요?`)) {
      return;
    }
    setActionError(null);
    const failed = await onRewind();
    if (failed) setActionError(failed);
  }

  /** 여기서 갈라 시작(M2-15): 이 메시지까지의 대화·기억을 새 방으로 복사하고 그 방으로 간다. 이 방은 그대로 */
  async function fork() {
    if (
      !window.confirm(
        "이 메시지까지의 대화와 기억을 복사해 새 채팅방을 만들까요? 지금 방은 그대로 남아요.",
      )
    ) {
      return;
    }
    setForking(true);
    setActionError(null);
    const result = await forkRoomAt(roomId, message.seq);
    if (!result.ok) {
      setForking(false);
      setActionError(result.error);
      return;
    }
    router.push(`/rooms/${result.roomId}`);
  }

  // 마지막 메시지: 말풍선 아래 도구 줄(늘 보임)
  const toolbar = isLast && !editing && (variantTools || canAct) && (
    <div
      role="toolbar"
      aria-label="메시지 도구"
      className={cn(
        "flex flex-wrap items-center gap-0.5 text-xs text-muted-foreground not-italic",
        isMe && "justify-end",
      )}
    >
      {variantTools}
      {canAct && (
        <>
          {likeable && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(TOOL_BUTTON, liked && "text-primary")}
              title={liked ? "좋아요 취소" : "좋아요 — 이 답의 길이·전개·대사 비율을 바로 배워요"}
              aria-pressed={liked}
              onClick={() => void like()}
            >
              <ThumbsUpIcon className={cn(liked && "fill-current")} />
              <ToolLabel>좋아요</ToolLabel>
            </Button>
          )}
          {inspectable && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={TOOL_BUTTON}
              title="프롬프트 보기"
              onClick={() => setInspecting(true)}
            >
              <ScrollTextIcon />
              <ToolLabel>프롬프트</ToolLabel>
            </Button>
          )}
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={TOOL_BUTTON}
            title="수정"
            onClick={startEdit}
          >
            <PencilIcon />
            <ToolLabel>수정</ToolLabel>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={TOOL_BUTTON}
            title="삭제"
            disabled={deleting}
            onClick={() => void remove()}
          >
            <Trash2Icon />
            <ToolLabel>{deleting ? "지우는 중…" : "삭제"}</ToolLabel>
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className={TOOL_BUTTON}
            title="여기서 갈라 시작 — 이 지점까지를 새 방으로 복사"
            disabled={forking}
            onClick={() => void fork()}
          >
            <GitBranchIcon />
            <ToolLabel>{forking ? "복사하는 중…" : "갈라 시작"}</ToolLabel>
          </Button>
          {onBookmark && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className={cn(TOOL_BUTTON, bookmarked && "text-primary")}
              title={bookmarked ? "책갈피 빼기" : "책갈피 — 나중에 이 메시지로 바로 옮겨 가요"}
              aria-pressed={bookmarked}
              onClick={onBookmark}
            >
              <BookmarkIcon className={cn(bookmarked && "fill-current")} />
              <ToolLabel>책갈피</ToolLabel>
            </Button>
          )}
        </>
      )}
    </div>
  );
  // 그 위의 메시지: 말풍선 옆 ⋮ 메뉴
  const menu = !isLast && canAct && !editing && (
    <MessageMenu
      label={label}
      onEdit={startEdit}
      onRewind={() => void rewind()}
      onDelete={() => void remove()}
      onFork={() => void fork()}
      onInspect={inspectable ? () => setInspecting(true) : undefined}
      liked={liked}
      onLike={likeable ? () => void like() : undefined}
      bookmarked={bookmarked}
      onBookmark={onBookmark}
    />
  );
  // 책갈피 표시(이름 옆·내레이션 앞). 마지막 메시지는 도구 줄 버튼이 함께 보인다
  const mark = bookmarked && (
    <BookmarkIcon
      role="img"
      aria-label="책갈피"
      className="inline size-3.5 shrink-0 fill-current align-[-2px] text-primary"
    />
  );
  const inspector = inspectable && inspecting && (
    <PromptInspector roomId={roomId} messageId={message.id} onClose={() => setInspecting(false)} />
  );
  const problem = actionError && (
    <p role="alert" className="text-sm text-destructive not-italic">
      {actionError}
    </p>
  );
  const editor = editing && (
    <MessageEditor
      role={message.role}
      initial={message.content}
      onCancel={() => setEditing(false)}
      onSave={async (content) => {
        const failed = await onEdit(content);
        if (!failed) setEditing(false);
        return failed;
      }}
    />
  );

  if (isNarration) {
    return (
      <li data-seq={message.seq} className="flex flex-col gap-1 text-muted-foreground italic">
        {editor || (
          <div className="flex items-start gap-1">
            {mark}
            <div data-message-body="" className="min-w-0 flex-1">
              <Narration text={message.content} />
            </div>
            {menu}
          </div>
        )}
        {toolbar}
        {problem}
        {inspector}
      </li>
    );
  }

  return (
    <li
      data-seq={message.seq}
      className={cn("flex items-start gap-2", isMe && "flex-row-reverse")}
      aria-busy={status === "waiting" || status === "streaming" || undefined}
    >
      <ChatAvatar url={avatarUrl} name={name} />
      <div className={cn("flex min-w-0 flex-1 flex-col gap-1", isMe ? "items-end" : "items-start")}>
        <span className="flex items-center gap-1 text-xs text-muted-foreground">
          {name}
          {mark}
        </span>
        {showState && message.role === "character" && !editing && (
          <ReplyStateBar state={replyState} />
        )}
        {editor || (
          <div className={cn("flex w-full items-center gap-1", isMe && "flex-row-reverse")}>
            {status === "error" ? (
              <p className="max-w-[85%] rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground">
                답을 받지 못했어요.
              </p>
            ) : (
              <div
                data-message-body=""
                className={cn(
                  "max-w-[85%] min-w-0 rounded-lg px-3 py-2",
                  isMe ? "bg-primary text-primary-foreground" : "bg-muted",
                )}
              >
                {waitingBody ? (
                  <span className="text-muted-foreground">입력 중…</span>
                ) : (
                  <Narration
                    text={bodyText}
                    tone={isMe ? "primary" : "muted"}
                    trailing={
                      status === "streaming" && <span className="ml-0.5 animate-pulse">▍</span>
                    }
                  />
                )}
              </div>
            )}
            {menu}
          </div>
        )}
        {status === "stopped" && !editing && (
          <span className="text-xs text-muted-foreground">중단됨</span>
        )}
        {toolbar}
        {problem}
        {inspector}
      </div>
    </li>
  );
}

/** 말풍선 옆 ⋮ 메뉴(마지막이 아닌 메시지의 수정·되감기·삭제) */
function MessageMenu({
  label,
  onEdit,
  onRewind,
  onDelete,
  onFork,
  onInspect,
  liked = false,
  onLike,
  bookmarked = false,
  onBookmark,
}: {
  label: string;
  onEdit: () => void;
  onRewind: () => void;
  onDelete: () => void;
  /** 여기서 갈라 시작(M2-15) */
  onFork: () => void;
  /** 캐릭터 답이면 "프롬프트 보기"(M1-10) */
  onInspect?: () => void;
  /** 캐릭터 답이면 "좋아요"(M1-18) */
  liked?: boolean;
  onLike?: () => void;
  bookmarked?: boolean;
  onBookmark?: () => void;
}) {
  return (
    <div className="flex shrink-0 flex-col items-center gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-7 shrink-0 text-muted-foreground not-italic"
            aria-label={`${label} 메뉴`}
          >
            <EllipsisVerticalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          {onLike && (
            <DropdownMenuItem onSelect={onLike}>
              <ThumbsUpIcon />
              {liked ? "좋아요 취소" : "좋아요"}
            </DropdownMenuItem>
          )}
          <DropdownMenuItem onSelect={onEdit}>
            <PencilIcon />
            수정
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onRewind}>
            <Undo2Icon />
            여기로 되감기
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onDelete}>
            <Trash2Icon />
            삭제
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onFork}>
            <GitBranchIcon />
            여기서 갈라 시작
          </DropdownMenuItem>
          {onInspect && (
            <DropdownMenuItem onSelect={onInspect}>
              <ScrollTextIcon />
              프롬프트 보기
            </DropdownMenuItem>
          )}
          {onBookmark && (
            <DropdownMenuItem onSelect={onBookmark}>
              <BookmarkIcon />
              {bookmarked ? "책갈피 빼기" : "책갈피"}
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {/* 위의 메시지는 도구 줄이 없으니 좋아요한 답은 ⋮ 아래 작은 표시로(M1-18) */}
      {liked && (
        <ThumbsUpIcon
          role="img"
          aria-label="좋아요한 답"
          className="size-3.5 fill-current text-primary"
        />
      )}
    </div>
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
