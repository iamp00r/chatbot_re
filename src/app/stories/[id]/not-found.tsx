import Link from "next/link";

export default function StoryNotFound() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-6 py-12">
      <h1 className="text-2xl font-semibold tracking-tight">작품을 찾을 수 없어요</h1>
      <p className="text-muted-foreground">지워졌거나, 비공개로 바뀌었거나, 주소가 잘못됐어요.</p>
      <Link href="/stories" className="text-sm underline">
        내 작품으로 가기
      </Link>
    </main>
  );
}
