import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { Button } from "@/components/ui/button";
import { requireProfile } from "@/lib/auth/dal";
import { VISIBILITY_LABELS } from "@/lib/stories/fields";
import { listMyStories } from "@/lib/stories/queries";

export const metadata: Metadata = { title: "내 작품 · Loom" };

export default function StoriesPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Link href="/" className="text-sm text-muted-foreground hover:underline">
            ← 홈
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">내 작품</h1>
        </div>
        <Button asChild>
          <Link href="/stories/new">새 작품</Link>
        </Button>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <StoryList />
      </Suspense>
    </main>
  );
}

async function StoryList() {
  const { user } = await requireProfile();
  const stories = await listMyStories(user.id);

  if (stories.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
        아직 만든 작품이 없어요. 오른쪽 위 <span className="font-medium">새 작품</span>으로 시작해
        보세요.
      </p>
    );
  }

  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      {stories.map((s) => (
        <li key={s.id}>
          <Link href={`/stories/${s.id}`} className="flex items-center gap-4 p-4 hover:bg-accent">
            <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-sm text-muted-foreground">
              {s.character?.avatarUrl ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={s.character.avatarUrl} alt="" className="size-full object-cover" />
              ) : (
                (s.character?.name ?? s.title).slice(0, 1)
              )}
            </span>
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="font-medium">{s.title}</span>
              <span className="truncate text-sm text-muted-foreground">
                {s.characters.length > 0
                  ? `${s.characters.map((c) => c.name).join(", ")} 등장`
                  : "등장 캐릭터 없음"}
                {s.description ? ` · ${s.description}` : ""}
              </span>
            </span>
            <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs text-muted-foreground">
              {VISIBILITY_LABELS[s.visibility]}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
