import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { getRoomMemory } from "@/app/rooms/actions";
import { MemoryBoard } from "@/components/memory/memory-board";
import { requireProfile } from "@/lib/auth/dal";
import { getMyRoomTitle } from "@/lib/rooms/queries";

export const metadata: Metadata = { title: "기억 · Loom" };

/**
 * 기억 표(M2 묶음 C1, M2-6·7): 채팅 ⋮ "기억 보기"로 온다. 표에서 고치면 잠기고 AI는 그 항목을 바꾸지 않는다.
 * `?since=<기록 번호>`(새 기억 알림, M2-10)로 오면 그 뒤 자동 추출이 만든·바꾼 항목을 강조한다.
 */
export default function RoomMemoryPage({ params, searchParams }: PageProps<"/rooms/[id]/memory">) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <Memory params={params} searchParams={searchParams} />
      </Suspense>
    </main>
  );
}

async function Memory({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { user } = await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const room = await getMyRoomTitle(user.id, id);
  if (!room) notFound();
  const rawSince = (await searchParams).since;
  const since =
    typeof rawSince === "string" && /^\d+$/.test(rawSince) ? Number(rawSince) : undefined;
  const result = await getRoomMemory(id, since);

  return (
    <>
      <header className="flex flex-col gap-1 border-b pb-4">
        <nav className="text-sm text-muted-foreground">
          <Link href={`/rooms/${id}`} className="hover:underline">
            ← 대화로 돌아가기
          </Link>
        </nav>
        <h1 className="text-xl font-semibold tracking-tight">기억 — {room.title}</h1>
        <p className="text-sm text-muted-foreground">
          대화에서 뽑은 인물·관계·기억이에요. 고치거나 잠근 항목은 AI가 바꾸지 않아요.
        </p>
      </header>
      {result.ok ? (
        <MemoryBoard roomId={id} initialView={result.view} />
      ) : (
        <p role="alert" className="text-sm text-destructive">
          {result.error}
        </p>
      )}
    </>
  );
}
