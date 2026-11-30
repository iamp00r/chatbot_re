import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { requireProfile } from "@/lib/auth/dal";
import { parseExampleDialogue } from "@/lib/characters/example-dialogue";
import { VISIBILITY_LABELS } from "@/lib/stories/fields";
import { getSharedStory } from "@/lib/stories/queries";

import { CopyLinkButton } from "./copy-link-button";

export const metadata: Metadata = { title: "작품 · Loom" };

/**
 * 작품 보기. 내 작품이면 수정·공유 안내를, 남의 링크 공유 작품이면 표시용 정보만 보여 준다.
 * (작품 상세의 "대화 시작"은 M1-4에서 붙인다)
 */
export default function StoryPage({ params }: PageProps<"/stories/[id]">) {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <StoryView params={params} />
      </Suspense>
    </main>
  );
}

async function StoryView({ params }: { params: Promise<{ id: string }> }) {
  await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const story = await getSharedStory(id);
  if (!story) notFound();

  // 인트로는 줄 단위(내레이션 / 나 / 캐릭터). 캐릭터 줄의 이름은 등장 캐릭터(MVP 1명)
  const introLines = parseExampleDialogue(story.intro);
  const charName = story.characters[0]?.name ?? "캐릭터";

  return (
    <article className="flex flex-col gap-8">
      <header className="flex flex-col gap-2">
        {story.isOwner ? (
          <Link href="/stories" className="text-sm text-muted-foreground hover:underline">
            ← 내 작품
          </Link>
        ) : (
          <Link href="/" className="text-sm text-muted-foreground hover:underline">
            ← 홈
          </Link>
        )}
        <div className="flex items-start justify-between gap-4">
          <h1 className="text-2xl font-semibold tracking-tight">{story.title}</h1>
          {story.isOwner && (
            <Button asChild variant="secondary" size="sm">
              <Link href={`/stories/${story.id}/edit`}>수정</Link>
            </Button>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          만든 사람 {story.ownerNickname}
          {story.isOwner && ` · ${VISIBILITY_LABELS[story.visibility]}`}
        </p>
        {story.tags.length > 0 && (
          <ul className="flex flex-wrap gap-2" aria-label="태그">
            {story.tags.map((t) => (
              <li key={t} className="rounded-full border px-2 py-0.5 text-xs">
                #{t}
              </li>
            ))}
          </ul>
        )}
      </header>

      {story.isOwner && (
        <section className="flex flex-col gap-2 rounded-lg border bg-muted/40 p-4 text-sm">
          {story.visibility === "unlisted" ? (
            <>
              <p>
                <span className="font-medium">링크 공유 중</span> — 이 주소를 아는 사람은 로그인하면
                소개·등장인물·인트로를 볼 수 있어요.
              </p>
              <CopyLinkButton path={`/stories/${story.id}`} />
            </>
          ) : (
            <p className="text-muted-foreground">
              비공개 작품이에요. 다른 사람에게 보여 주려면 수정에서 공개 범위를 &lsquo;링크
              공유&rsquo;로 바꾸세요.
            </p>
          )}
        </section>
      )}

      {story.description && (
        <section className="flex flex-col gap-2">
          <h2 className="font-semibold">소개</h2>
          <p className="whitespace-pre-wrap text-muted-foreground">{story.description}</p>
        </section>
      )}

      <section className="flex flex-col gap-3">
        <h2 className="font-semibold">등장인물</h2>
        <ul className="flex flex-col gap-2">
          {story.characters.map((c) => (
            <li key={c.id} className="flex items-center gap-3">
              <span className="flex size-10 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-sm text-muted-foreground">
                {c.avatarUrl ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={c.avatarUrl} alt="" className="size-full object-cover" />
                ) : (
                  c.name.slice(0, 1)
                )}
              </span>
              <span className="flex flex-col">
                <span className="font-medium">{c.name}</span>
                {c.tagline && <span className="text-sm text-muted-foreground">{c.tagline}</span>}
              </span>
            </li>
          ))}
        </ul>
      </section>

      <section className="flex flex-col gap-2">
        <h2 className="font-semibold">인트로</h2>
        <ol className="flex flex-col gap-3 rounded-lg border p-4">
          {introLines.map((line, i) => (
            <li key={i} className="flex flex-col gap-1">
              {line.role !== "narrator" && (
                <span className="text-xs text-muted-foreground">
                  {line.role === "char" ? charName : "나"}
                </span>
              )}
              <p
                className={
                  line.role === "narrator"
                    ? "whitespace-pre-wrap text-muted-foreground italic"
                    : "whitespace-pre-wrap"
                }
              >
                {line.text}
              </p>
            </li>
          ))}
        </ol>
      </section>
    </article>
  );
}
