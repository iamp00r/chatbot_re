import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { getMyRoom, type RoomView } from "@/lib/rooms/queries";

export const metadata: Metadata = { title: "채팅 · Loom" };

/**
 * 채팅 화면(M1-4: 인트로 메시지 보기까지). 메시지 입력·스트리밍은 M1-5, 서술 형식(*행동*)은 M1-6.
 */
export default function RoomPage({ params }: PageProps<"/rooms/[id]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-6 py-8">
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <Room params={params} />
      </Suspense>
    </main>
  );
}

async function Room({ params }: { params: Promise<{ id: string }> }) {
  const { user, profile } = await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const room = await getMyRoom(user.id, id);
  if (!room) notFound();

  const myName = room.personaName ?? profile.nickname;

  return (
    <>
      <header className="flex flex-col gap-1 border-b pb-4">
        <Link
          href={`/stories/${room.storyId}`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← {room.storyTitle}
        </Link>
        <h1 className="text-xl font-semibold tracking-tight">{room.title}</h1>
        <p className="text-sm text-muted-foreground">
          {room.characters.map((c) => c.name).join(", ")} · 나: {myName}
        </p>
      </header>

      <ol className="flex flex-1 flex-col gap-4" aria-label="대화">
        {room.messages.map((m) => (
          <MessageItem key={m.id} message={m} room={room} myName={myName} />
        ))}
      </ol>

      <div className="sticky bottom-0 border-t bg-background py-4">
        <p className="rounded-md border border-dashed p-3 text-sm text-muted-foreground">
          메시지 보내기는 다음 단계에서 열려요.
        </p>
      </div>
    </>
  );
}

function MessageItem({
  message,
  room,
  myName,
}: {
  message: RoomView["messages"][number];
  room: RoomView;
  myName: string;
}) {
  if (message.role === "narrator" || message.role === "system") {
    return <li className="whitespace-pre-wrap text-muted-foreground italic">{message.content}</li>;
  }
  const isMe = message.role === "user";
  const character = room.characters.find((c) => c.id === message.characterId);
  const name = isMe ? myName : (character?.name ?? "캐릭터");
  return (
    <li className={isMe ? "flex flex-col items-end gap-1" : "flex flex-col items-start gap-1"}>
      <span className="text-xs text-muted-foreground">{name}</span>
      <p
        className={
          isMe
            ? "max-w-[85%] rounded-lg bg-primary px-3 py-2 whitespace-pre-wrap text-primary-foreground"
            : "max-w-[85%] rounded-lg bg-muted px-3 py-2 whitespace-pre-wrap"
        }
      >
        {message.content}
      </p>
    </li>
  );
}
