import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PersonaForm } from "@/components/editor/persona-form";
import { requireProfile } from "@/lib/auth/dal";
import { listMyPersonas } from "@/lib/personas/queries";

export const metadata: Metadata = { title: "새 페르소나 · Loom" };

export default function NewPersonaPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-1">
        <Link href="/personas" className="text-sm text-muted-foreground hover:underline">
          ← 내 페르소나
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">새 페르소나</h1>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <NewPersona />
      </Suspense>
    </main>
  );
}

async function NewPersona() {
  const { user } = await requireProfile();
  const existing = await listMyPersonas(user.id);
  return <PersonaForm isFirst={existing.length === 0} />;
}
