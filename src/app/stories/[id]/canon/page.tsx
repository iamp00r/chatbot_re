import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { CanonEditor } from "@/components/memory/canon-editor";
import { requireProfile } from "@/lib/auth/dal";
import { loadCanon } from "@/lib/stories/canon";
import { getSharedStory } from "@/lib/stories/queries";

export const metadata: Metadata = { title: "원작 기억 · Loom" };

/**
 * 원작 기억 입력(M2-14). 내 작품만. 넣은 인물·관계·기억은 이 작품으로 **새로 만드는** 채팅방에 복사된다
 * (이미 있는 방은 그대로). 작품 보기 화면의 "원작 기억"으로 온다.
 */
export default function CanonPage({ params }: PageProps<"/stories/[id]/canon">) {
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <CanonView params={params} />
      </Suspense>
    </main>
  );
}

async function CanonView({ params }: { params: Promise<{ id: string }> }) {
  await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const story = await getSharedStory(id);
  if (!story || !story.isOwner) notFound();
  const canon = await loadCanon(
    story.id,
    story.characters.map((c) => ({ id: c.id, name: c.name })),
  );

  return (
    <>
      <header className="flex flex-col gap-1 border-b pb-4">
        <Link
          href={`/stories/${story.id}`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← {story.title}
        </Link>
        <h1 className="text-xl font-semibold tracking-tight">원작 기억</h1>
        <p className="text-sm text-muted-foreground">
          이야기가 시작될 때 이미 있는 인물·관계·기억이에요. 이 작품으로 새 채팅방을 만들면
          복사돼요(이미 있는 방은 그대로).
        </p>
      </header>
      <CanonEditor storyId={story.id} canon={canon} />
    </>
  );
}
