import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { CharacterForm } from "@/components/editor/character-form";
import { requireProfile } from "@/lib/auth/dal";

export const metadata: Metadata = { title: "새 캐릭터 · Loom" };

export default function NewCharacterPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-1">
        <Link href="/characters" className="text-sm text-muted-foreground hover:underline">
          ← 내 캐릭터
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">새 캐릭터</h1>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <NewCharacter />
      </Suspense>
    </main>
  );
}

async function NewCharacter() {
  await requireProfile();
  return <CharacterForm />;
}
