import Link from "next/link";

export default function CharacterNotFound() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-6 py-12">
      <h1 className="text-2xl font-semibold tracking-tight">캐릭터를 찾을 수 없어요</h1>
      <p className="text-muted-foreground">지워졌거나 내 캐릭터가 아니에요.</p>
      <Link href="/characters" className="text-sm underline">
        내 캐릭터로 돌아가기
      </Link>
    </main>
  );
}
