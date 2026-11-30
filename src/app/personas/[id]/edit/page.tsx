import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { PersonaForm } from "@/components/editor/persona-form";
import { requireProfile } from "@/lib/auth/dal";
import { getMyPersona } from "@/lib/personas/queries";

import { DeletePersonaButton } from "./delete-button";

export const metadata: Metadata = { title: "페르소나 수정 · Loom" };

export default function EditPersonaPage({ params }: PageProps<"/personas/[id]/edit">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-1">
        <Link href="/personas" className="text-sm text-muted-foreground hover:underline">
          ← 내 페르소나
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">페르소나 수정</h1>
      </div>
      {/* Cache Components: params는 요청 시점 값이라 Suspense 안에서 읽는다 */}
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <EditPersona params={params} />
      </Suspense>
    </main>
  );
}

async function EditPersona({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const persona = await getMyPersona(user.id, id);
  if (!persona) notFound();

  return (
    <div className="flex flex-col gap-12">
      {/* key: 저장으로 값이 바뀌면 폼을 새로 만든다(숨겨 둔 화면의 옛 state를 버림) */}
      <PersonaForm
        key={`${persona.updatedAt}-${persona.isDefault}`}
        personaId={persona.id}
        initial={{ name: persona.name, description: persona.description ?? "" }}
        alreadyDefault={persona.isDefault}
        initialAvatarUrl={persona.avatarUrl}
      />
      <section className="flex flex-col gap-3 rounded-lg border border-destructive/30 p-4">
        <h2 className="font-semibold">페르소나 지우기</h2>
        <p className="text-sm text-muted-foreground">
          지우면 되돌릴 수 없어요. 이 페르소나로 하던 채팅방은 페르소나 없이 이어져요.
          {persona.isDefault && " 기본 페르소나를 지우면 남은 것 중 하나가 기본이 돼요."}
        </p>
        <DeletePersonaButton id={persona.id} name={persona.name} />
      </section>
    </div>
  );
}
