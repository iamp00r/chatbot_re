import Link from "next/link";

import { RoomMenu } from "@/components/rooms/room-menu";
import { previewLine } from "@/lib/rooms/fields";
import type { RoomListItem } from "@/lib/rooms/queries";
import { formatRoomTime } from "@/lib/rooms/time";

/**
 * 채팅방 목록(M1-11). `/rooms`와 홈의 "최근 대화"가 같이 쓴다.
 * 줄을 누르면 방으로, 오른쪽 ⋮ 메뉴로 이름 바꾸기·삭제.
 */
export function RoomList({
  rooms,
  myName,
  now = new Date(),
}: {
  rooms: RoomListItem[];
  /** 페르소나가 없는 방에서 "나"의 이름(닉네임) */
  myName: string;
  now?: Date;
}) {
  return (
    <ul className="flex flex-col divide-y rounded-lg border" aria-label="채팅방 목록">
      {rooms.map((r) => {
        const who =
          r.lastRole === "user"
            ? `${r.personaName ?? myName}: `
            : r.lastRole === "character" && r.characterName
              ? `${r.characterName}: `
              : "";
        const preview = previewLine(r.lastContent);
        return (
          <li key={r.id} className="flex items-center gap-1 pr-2 hover:bg-accent">
            <Link
              href={`/rooms/${r.id}`}
              className="flex min-w-0 flex-1 items-center gap-3 p-3"
              aria-label={r.title}
            >
              <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-sm text-muted-foreground">
                {r.characterAvatarUrl ? (
                  // Supabase Storage 공개 주소. 프로젝트 주소가 환경마다 달라 next/image 대신 img
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={r.characterAvatarUrl} alt="" className="size-full object-cover" />
                ) : (
                  (r.characterName?.slice(0, 1) ?? "?")
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span className="flex items-baseline justify-between gap-3">
                  <span className="truncate font-medium">{r.title}</span>
                  <time
                    dateTime={r.lastMessageAt}
                    className="shrink-0 text-xs text-muted-foreground"
                  >
                    {formatRoomTime(r.lastMessageAt, now)}
                  </time>
                </span>
                <span className="truncate text-xs text-muted-foreground">
                  {r.title !== r.storyTitle && r.storyTitle ? `${r.storyTitle} · ` : ""}
                  {r.characterName ?? "등장인물 없음"} · 나: {r.personaName ?? myName}
                </span>
                {preview && (
                  <span
                    className="truncate text-sm text-muted-foreground"
                    data-testid="room-preview"
                  >
                    {who}
                    {preview}
                  </span>
                )}
              </span>
            </Link>
            <RoomMenu
              roomId={r.id}
              title={r.title}
              customTitle={r.customTitle}
              storyTitle={r.storyTitle}
              afterDelete="refresh"
            />
          </li>
        );
      })}
    </ul>
  );
}
