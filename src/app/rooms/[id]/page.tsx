import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { AiNotice } from "@/components/chat/ai-notice";
import { RoomChat } from "@/components/chat/room-chat";
import { RoomMenu } from "@/components/rooms/room-menu";
import { getMyRoom, latestMemoryOpId } from "@/lib/rooms/queries";

export const metadata: Metadata = { title: "채팅 · Loom" };

/**
 * 채팅 화면. 저장된 메시지(인트로 포함)를 읽어 `RoomChat`에 넘기고, 입력·스트리밍은 그쪽이 맡는다(M1-5).
 * 메시지의 서술 형식·아바타는 M1-6. 상단 AI 생성 표시는 M1-12. 머리의 "모델: …"과 ⋮ 메뉴 모델 고르기는 M1-15.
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
  const [room, memorySince] = await Promise.all([getMyRoom(user.id, id), latestMemoryOpId(id)]);
  if (!room) notFound();

  const myName = room.personaName ?? profile.nickname;

  return (
    <>
      <header className="flex flex-col gap-1 border-b pb-4">
        <nav className="flex min-w-0 gap-2 text-sm text-muted-foreground">
          <Link href="/rooms" className="hover:underline">
            ← 내 채팅방
          </Link>
          <span aria-hidden>·</span>
          <Link href={`/stories/${room.storyId}`} className="truncate hover:underline">
            작품: {room.storyTitle}
          </Link>
        </nav>
        <div className="flex items-center justify-between gap-2">
          <h1 className="min-w-0 truncate text-xl font-semibold tracking-tight">{room.title}</h1>
          <RoomMenu
            roomId={room.id}
            title={room.title}
            customTitle={room.customTitle}
            storyTitle={room.storyTitle}
            afterDelete="list"
            chatModel={room.chatModel}
          />
        </div>
        <p className="text-sm text-muted-foreground">
          {room.characters.map((c) => c.name).join(", ")} · 나: {myName} ·{" "}
          <span data-testid="room-chat-model">모델: {room.chatModel.label}</span>
        </p>
      </header>

      {/* AI 생성 표시(M1-12): 대화 맨 앞에 한 번 고지, 스크롤하면 함께 올라간다 */}
      <AiNotice />

      <RoomChat
        roomId={room.id}
        initialMessages={room.messages}
        characters={room.characters}
        myName={myName}
        myAvatarUrl={room.personaAvatarUrl}
        introLastSeq={room.introLastSeq}
        likedMessageIds={room.likedMessageIds}
        memorySince={memorySince}
        autoContinue={room.autoContinue}
      />
    </>
  );
}
