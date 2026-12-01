import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { RoomChat } from "@/components/chat/room-chat";
import { getMyRoom } from "@/lib/rooms/queries";

export const metadata: Metadata = { title: "채팅 · Loom" };

/**
 * 채팅 화면. 저장된 메시지(인트로 포함)를 읽어 `RoomChat`에 넘기고, 입력·스트리밍은 그쪽이 맡는다(M1-5).
 * 메시지의 서술 형식·아바타는 M1-6.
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

      <RoomChat
        roomId={room.id}
        initialMessages={room.messages}
        characters={room.characters}
        myName={myName}
        myAvatarUrl={room.personaAvatarUrl}
        introLastSeq={room.introLastSeq}
      />
    </>
  );
}
