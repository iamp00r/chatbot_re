import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { Button } from "@/components/ui/button";
import { requireProfile } from "@/lib/auth/dal";
import { listMyCharacters } from "@/lib/characters/queries";

export const metadata: Metadata = { title: "내 캐릭터 · Loom" };

export default function CharactersPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Link href="/" className="text-sm text-muted-foreground hover:underline">
            ← 홈
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">내 캐릭터</h1>
        </div>
        <Button asChild>
          <Link href="/characters/new">새 캐릭터</Link>
        </Button>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <CharacterList />
      </Suspense>
    </main>
  );
}

async function CharacterList() {
  const { user } = await requireProfile();
  const characters = await listMyCharacters(user.id);

  if (characters.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
        아직 만든 캐릭터가 없어요. 오른쪽 위 <span className="font-medium">새 캐릭터</span>로 시작해
        보세요.
      </p>
    );
  }

  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      {characters.map((c) => (
        <li key={c.id}>
          <Link
            href={`/characters/${c.id}/edit`}
            className="flex items-center gap-4 p-4 hover:bg-accent"
          >
            <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-sm text-muted-foreground">
              {c.avatarUrl ? (
                // Supabase Storage 공개 주소. 프로젝트 주소가 환경마다 달라 next/image 대신 img
                // eslint-disable-next-line @next/next/no-img-element
                <img src={c.avatarUrl} alt="" className="size-full object-cover" />
              ) : (
                c.name.slice(0, 1)
              )}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="font-medium">{c.name}</span>
              {c.tagline && (
                <span className="truncate text-sm text-muted-foreground">{c.tagline}</span>
              )}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
