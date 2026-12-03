"use client";

import {
  BrainIcon,
  EllipsisVerticalIcon,
  PanelTopIcon,
  PencilIcon,
  Trash2Icon,
} from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { deleteRoom, renameRoom, setRoomChatModel } from "@/app/rooms/actions";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { useReplyStateVisible } from "@/hooks/use-reply-state-visible";
import { CHAT_MODELS, type CurrentChatModel } from "@/lib/chat/models";
import { ROOM_TITLE_MAX } from "@/lib/rooms/fields";

/**
 * 채팅방 ⋮ 메뉴(M1-11, F-CH-8): 이름 바꾸기·지우기. 목록의 줄마다, 채팅 화면 머리에 붙는다.
 * - 이름 바꾸기: 대화 상자. 비우면 작품 제목으로 돌아간다.
 * - 지우기: 확인 창. 지우면 목록은 새로 읽고, 채팅 화면에서는 목록(/rooms)으로 간다.
 * - 답할 모델(M1-15, 채팅 화면만 `chatModel`을 넘긴다): 고르면 바로 저장하고 화면을 새로 읽는다.
 *   대화 도중에도 바꿀 수 있고, 다음 답(다시 생성 포함)부터 새 모델이 답한다.
 * - 기억 보기(채팅 화면만 — `chatModel`을 넘길 때): 기억 표 페이지(/rooms/[id]/memory, M2 묶음 C1)로 간다.
 */
export function RoomMenu({
  roomId,
  title,
  customTitle,
  storyTitle,
  afterDelete,
  chatModel,
}: {
  roomId: string;
  /** 지금 보이는 이름 */
  title: string;
  /** 사용자가 정한 이름(없으면 null) — 이름 칸의 처음 값 */
  customTitle: string | null;
  storyTitle: string;
  /** "refresh": 지금 화면을 새로 읽는다(목록) / "list": 목록으로 간다(채팅 화면) */
  afterDelete: "refresh" | "list";
  /** 지금 답할 모델. 넘기면 메뉴에 모델 고르기가 붙는다(채팅 화면) */
  chatModel?: CurrentChatModel;
}) {
  const router = useRouter();
  const [renaming, setRenaming] = useState(false);
  // 상태창(M2-19) 보이기·숨기기 — 채팅 화면만(기억 보기와 같은 자리)
  const [stateVisible, setStateVisible] = useReplyStateVisible();
  const [pending, startTransition] = useTransition();

  const onDelete = () => {
    if (
      !window.confirm(`"${title}" 채팅방을 지울까요? 대화 내용이 모두 사라지고 되돌릴 수 없어요.`)
    ) {
      return;
    }
    startTransition(async () => {
      const result = await deleteRoom(roomId);
      if (!result.ok) {
        window.alert(result.error);
        return;
      }
      if (afterDelete === "list") router.replace("/rooms");
      else router.refresh();
    });
  };

  const onPickModel = (modelId: string) => {
    if (modelId === chatModel?.id) return;
    startTransition(async () => {
      const result = await setRoomChatModel(roomId, modelId);
      if (!result.ok) {
        window.alert(result.error);
        return;
      }
      router.refresh();
    });
  };

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="size-8 shrink-0 text-muted-foreground"
            aria-label={`${title} 채팅방 메뉴`}
            disabled={pending}
          >
            <EllipsisVerticalIcon />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => setRenaming(true)}>
            <PencilIcon />
            이름 바꾸기
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={onDelete}>
            <Trash2Icon />
            삭제
          </DropdownMenuItem>
          {chatModel && (
            <>
              <DropdownMenuItem onSelect={() => router.push(`/rooms/${roomId}/memory`)}>
                <BrainIcon />
                기억 보기
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setStateVisible(!stateVisible)}>
                <PanelTopIcon />
                {stateVisible ? "상태창 숨기기" : "상태창 보이기"}
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>답할 모델</DropdownMenuLabel>
              <DropdownMenuRadioGroup value={chatModel.id ?? ""} onValueChange={onPickModel}>
                {CHAT_MODELS.map((m) => (
                  <DropdownMenuRadioItem key={m.id} value={m.id}>
                    <span className="flex flex-col">
                      <span>{m.label}</span>
                      <span className="text-xs text-muted-foreground">{m.note}</span>
                    </span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      {renaming && (
        <RenameDialog
          roomId={roomId}
          customTitle={customTitle}
          storyTitle={storyTitle}
          onClose={() => setRenaming(false)}
          onSaved={() => {
            setRenaming(false);
            router.refresh();
          }}
        />
      )}
    </>
  );
}

function RenameDialog({
  roomId,
  customTitle,
  storyTitle,
  onClose,
  onSaved,
}: {
  roomId: string;
  customTitle: string | null;
  storyTitle: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const [value, setValue] = useState(customTitle ?? storyTitle);
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  const length = [...value.trim()].length;

  const onSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    startTransition(async () => {
      const result = await renameRoom(roomId, value);
      if (!result.ok) {
        setError(result.error);
        return;
      }
      onSaved();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>이름 바꾸기</DialogTitle>
          <DialogDescription>비워 두면 작품 제목({storyTitle})으로 보여요.</DialogDescription>
        </DialogHeader>
        <form onSubmit={onSubmit} className="flex flex-col gap-3">
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="room-title">채팅방 이름</Label>
            <Input
              id="room-title"
              value={value}
              onChange={(e) => {
                setValue(e.target.value);
                setError(null);
              }}
              placeholder={storyTitle}
              autoFocus
              aria-invalid={length > ROOM_TITLE_MAX || undefined}
              aria-describedby="room-title-count"
            />
            <p
              id="room-title-count"
              className={
                length > ROOM_TITLE_MAX
                  ? "text-right text-xs text-destructive"
                  : "text-right text-xs text-muted-foreground"
              }
            >
              {length} / {ROOM_TITLE_MAX}
            </p>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose} disabled={pending}>
              취소
            </Button>
            <Button type="submit" disabled={pending || length > ROOM_TITLE_MAX}>
              {pending ? "저장 중…" : "저장"}
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
