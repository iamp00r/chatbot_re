import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { StoryForm } from "@/components/editor/story-form";
import { requireProfile } from "@/lib/auth/dal";
import { getMyStory, listCharacterOptions } from "@/lib/stories/queries";

import { DeleteStoryButton } from "./delete-button";

export const metadata: Metadata = { title: "작품 수정 · Loom" };

export default function EditStoryPage({ params }: PageProps<"/stories/[id]/edit">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <EditStory params={params} />
      </Suspense>
    </main>
  );
}

async function EditStory({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const [story, characters] = await Promise.all([
    getMyStory(user.id, id),
    listCharacterOptions(user.id),
  ]);
  if (!story) notFound();

  const { id: storyId, updatedAt, ...values } = story;
  return (
    <div className="flex flex-col gap-8">
      <div className="flex flex-col gap-1">
        <Link
          href={`/stories/${storyId}`}
          className="text-sm text-muted-foreground hover:underline"
        >
          ← 작품 보기
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">작품 수정</h1>
      </div>
      {/* key: 저장으로 값이 바뀌면 폼을 새로 만든다(숨겨 둔 화면의 옛 state를 버림) */}
      <StoryForm
        key={updatedAt ?? storyId}
        storyId={storyId}
        initial={values}
        characters={characters}
      />
      <section className="flex flex-col gap-3 rounded-lg border border-destructive/30 p-4">
        <h2 className="font-semibold">작품 지우기</h2>
        <p className="text-sm text-muted-foreground">
          지우면 되돌릴 수 없어요. 이 작품으로 만든 채팅방도 함께 지워져요. 캐릭터는 남아요.
        </p>
        <DeleteStoryButton id={storyId} title={story.title} />
      </section>
    </div>
  );
}
