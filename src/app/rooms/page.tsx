import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { RefreshOnReturn } from "@/components/rooms/refresh-on-return";
import { RoomList } from "@/components/rooms/room-list";
import { requireProfile } from "@/lib/auth/dal";
import { listMyRooms } from "@/lib/rooms/queries";

export const metadata: Metadata = { title: "내 채팅방 · Loom" };

/** 내 채팅방 목록(M1-11, F-CH-8): 최근 대화 순, 줄마다 ⋮ 메뉴로 이름 바꾸기·삭제 */
export default function RoomsPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-1">
        <Link href="/" className="text-sm text-muted-foreground hover:underline">
          ← 홈
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">내 채팅방</h1>
      </div>
      {/* 채팅방에서 뒤로 가기로 돌아오면 목록을 새로 읽는다(M1-11 검수) */}
      <RefreshOnReturn />
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <Rooms />
      </Suspense>
    </main>
  );
}

async function Rooms() {
  const { profile } = await requireProfile();
  const rooms = await listMyRooms();

  if (rooms.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
        아직 채팅방이 없어요.{" "}
        <Link href="/stories" className="font-medium underline">
          내 작품
        </Link>
        에서 &ldquo;대화 시작&rdquo;을 누르면 여기에 모여요.
      </p>
    );
  }
  return <RoomList rooms={rooms} myName={profile.nickname} />;
}
