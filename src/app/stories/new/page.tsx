import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { StoryForm } from "@/components/editor/story-form";
import { Button } from "@/components/ui/button";
import { requireProfile } from "@/lib/auth/dal";
import { listCharacterOptions } from "@/lib/stories/queries";

export const metadata: Metadata = { title: "새 작품 · Loom" };

export default function NewStoryPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-1">
        <Link href="/stories" className="text-sm text-muted-foreground hover:underline">
          ← 내 작품
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">새 작품</h1>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <NewStory />
      </Suspense>
    </main>
  );
}

async function NewStory() {
  const { user } = await requireProfile();
  const characters = await listCharacterOptions(user.id);
  if (characters.length === 0) {
    return (
      <div className="flex flex-col items-start gap-4 rounded-lg border border-dashed p-8">
        <p className="text-muted-foreground">
          작품에는 등장 캐릭터가 필요해요. 먼저 캐릭터를 만들어 주세요.
        </p>
        <Button asChild>
          <Link href="/characters/new">캐릭터 만들기</Link>
        </Button>
      </div>
    );
  }
  return <StoryForm characters={characters} />;
}
