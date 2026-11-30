import Link from "next/link";

export default function RoomNotFound() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-6 py-12">
      <h1 className="text-2xl font-semibold tracking-tight">채팅방을 찾을 수 없어요</h1>
      <p className="text-muted-foreground">지워졌거나 내 채팅방이 아니에요.</p>
      <Link href="/" className="text-sm underline">
        홈으로
      </Link>
    </main>
  );
}
