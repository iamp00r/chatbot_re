import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { AiNotice } from "@/components/chat/ai-notice";
import { ROOM_HEADER_ID } from "@/components/chat/chat-scroll-nav";
import { RoomChat } from "@/components/chat/room-chat";
import { RoomPersonaPicker } from "@/components/chat/room-persona";
import { RoomMenu } from "@/components/rooms/room-menu";
import { ThemeToggle } from "@/components/theme-toggle";
import { isOwnStorageAvatarUrl } from "@/lib/characters/avatar";
import { listMyPersonas } from "@/lib/personas/queries";
import { getMyRoom, latestMemoryOpId } from "@/lib/rooms/queries";
import { requireSupabaseEnv } from "@/lib/supabase/env";

export const metadata: Metadata = { title: "채팅 · Loom" };

/**
 * 채팅 화면. 저장된 메시지(인트로 포함)를 읽어 `RoomChat`에 넘기고, 입력·스트리밍은 그쪽이 맡는다(M1-5).
 * 메시지의 서술 형식·아바타는 M1-6. 상단 AI 생성 표시는 M1-12. 머리의 "모델: …"과 ⋮ 메뉴 모델 고르기는 M1-15.
 * 머리는 스크롤해도 위에 붙어 있고(sticky), "나: …"를 누르면 이 방의 페르소나를 바꾸거나 고친다. 옆에 화면 테마(다크 모드) 버튼.
 */
export default function RoomPage({ params }: PageProps<"/rooms/[id]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-6 px-6 pb-8">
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
  const [room, memorySince, personas] = await Promise.all([
    getMyRoom(user.id, id),
    latestMemoryOpId(id),
    listMyPersonas(user.id),
  ]);
  if (!room) notFound();

  const myName = room.personaName ?? profile.nickname;
  // 목록의 사진은 우리 Storage 버킷 주소만 그린다(getMyRoom과 같은 이유)
  const { url: supabaseUrl } = requireSupabaseEnv();
  const personaOptions = personas.map((p) => ({
    id: p.id,
    name: p.name,
    description: p.description,
    isDefault: p.isDefault,
    avatarUrl: isOwnStorageAvatarUrl(p.avatarUrl, supabaseUrl) ? p.avatarUrl : null,
    rawAvatarUrl: p.avatarUrl,
    updatedAt: p.updatedAt,
  }));

  return (
    <>
      {/* 스크롤해도 위에 붙어 있다. 메시지로 옮겨 갈 때(책갈피) 이 높이만큼 아래에 맞춘다 */}
      <header
        id={ROOM_HEADER_ID}
        className="sticky top-0 z-20 -mx-6 flex flex-col gap-1 border-b bg-background/95 px-6 pt-6 pb-3 backdrop-blur supports-[backdrop-filter]:bg-background/80"
      >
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
          <div className="flex shrink-0 items-center">
            <ThemeToggle />
            <RoomMenu
              roomId={room.id}
              title={room.title}
              customTitle={room.customTitle}
              storyTitle={room.storyTitle}
              afterDelete="list"
              chatModel={room.chatModel}
            />
          </div>
        </div>
        <p className="text-sm text-muted-foreground">
          {room.characters.map((c) => c.name).join(", ")} ·{" "}
          <RoomPersonaPicker
            roomId={room.id}
            personaId={room.personaId}
            myName={myName}
            nickname={profile.nickname}
            personas={personaOptions}
          />{" "}
          · <span data-testid="room-chat-model">모델: {room.chatModel.label}</span>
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
      />
    </>
  );
}
