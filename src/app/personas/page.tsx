import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { setDefaultPersona } from "@/app/personas/actions";
import { ChatAvatar } from "@/components/chat/chat-avatar";
import { Button } from "@/components/ui/button";
import { requireProfile } from "@/lib/auth/dal";
import { isOwnStorageAvatarUrl } from "@/lib/characters/avatar";
import { josa } from "@/lib/characters/fields";
import { listMyPersonas } from "@/lib/personas/queries";
import { requireSupabaseEnv } from "@/lib/supabase/env";

export const metadata: Metadata = { title: "내 페르소나 · Loom" };

export default function PersonasPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex items-center justify-between gap-4">
        <div className="flex flex-col gap-1">
          <Link href="/" className="text-sm text-muted-foreground hover:underline">
            ← 홈
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">내 페르소나</h1>
          <p className="text-sm text-muted-foreground">
            대화 속의 &lsquo;나&rsquo;예요. 새 채팅방은 기본 페르소나로 시작해요.
          </p>
        </div>
        <Button asChild>
          <Link href="/personas/new">새 페르소나</Link>
        </Button>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <PersonaList />
      </Suspense>
    </main>
  );
}

async function PersonaList() {
  const { user, profile } = await requireProfile();
  const personas = await listMyPersonas(user.id);
  const { url: supabaseUrl } = requireSupabaseEnv();

  if (personas.length === 0) {
    return (
      <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
        아직 페르소나가 없어요. 없으면 대화에서 닉네임(
        <span className="font-medium">{profile.nickname}</span>)으로 불려요. 오른쪽 위{" "}
        <span className="font-medium">새 페르소나</span>로 만들어 보세요.
      </p>
    );
  }

  return (
    <ul className="flex flex-col divide-y rounded-lg border">
      {personas.map((p) => (
        <li key={p.id} className="flex items-center gap-4 p-4">
          <ChatAvatar
            url={isOwnStorageAvatarUrl(p.avatarUrl, supabaseUrl) ? p.avatarUrl : null}
            name={p.name}
            className="size-10"
          />
          <Link
            href={`/personas/${p.id}/edit`}
            className="flex min-w-0 flex-1 flex-col hover:underline"
          >
            <span className="flex items-center gap-2 font-medium">
              {p.name}
              {p.isDefault && (
                <span className="rounded-full border px-2 py-0.5 text-xs font-normal text-muted-foreground">
                  기본
                </span>
              )}
            </span>
            {p.description && (
              <span className="truncate text-sm text-muted-foreground">{p.description}</span>
            )}
          </Link>
          {!p.isDefault && (
            <form action={setDefaultPersona}>
              <input type="hidden" name="id" value={p.id} />
              <Button
                type="submit"
                variant="outline"
                size="sm"
                aria-label={`${josa(p.name, "을", "를")} 기본으로`}
              >
                기본으로
              </Button>
            </form>
          )}
        </li>
      ))}
    </ul>
  );
}
