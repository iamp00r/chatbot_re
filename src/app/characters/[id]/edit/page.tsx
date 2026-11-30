import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { CharacterForm } from "@/components/editor/character-form";
import { requireProfile } from "@/lib/auth/dal";
import { getMyCharacter } from "@/lib/characters/queries";

import { DeleteCharacterButton } from "./delete-button";

export const metadata: Metadata = { title: "캐릭터 수정 · Loom" };

export default function EditCharacterPage({ params }: PageProps<"/characters/[id]/edit">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-1">
        <Link href="/characters" className="text-sm text-muted-foreground hover:underline">
          ← 내 캐릭터
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">캐릭터 수정</h1>
      </div>
      {/* Cache Components: params는 요청 시점 값이라 Suspense 안에서 읽는다 */}
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <EditCharacter params={params} />
      </Suspense>
    </main>
  );
}

async function EditCharacter({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const character = await getMyCharacter(user.id, id);
  if (!character) notFound();

  const { id: characterId, avatarUrl, updatedAt, ...fields } = character;
  return (
    <div className="flex flex-col gap-12">
      {/* key: 저장으로 값이 바뀌면 폼을 새로 만든다(숨겨 둔 화면의 옛 state를 버림) */}
      <CharacterForm
        key={updatedAt ?? characterId}
        characterId={characterId}
        initial={fields}
        initialAvatarUrl={avatarUrl}
      />
      <section className="flex flex-col gap-3 rounded-lg border border-destructive/30 p-4">
        <h2 className="font-semibold">캐릭터 지우기</h2>
        <p className="text-sm text-muted-foreground">
          지우면 되돌릴 수 없어요. 이 캐릭터가 들어간 작품의 등장인물 목록에서도 빠져요.
        </p>
        <DeleteCharacterButton id={characterId} name={character.name} />
      </section>
    </div>
  );
}
