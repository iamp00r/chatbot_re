import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { Button } from "@/components/ui/button";
import { requireProfile } from "@/lib/auth/dal";
import { parseExampleDialogue } from "@/lib/characters/example-dialogue";
import { pickDefaultPersona } from "@/lib/personas/fields";
import { listMyPersonas } from "@/lib/personas/queries";
import { RefreshOnReturn } from "@/components/rooms/refresh-on-return";
import { listMyRoomsForStory } from "@/lib/rooms/queries";
import { VISIBILITY_LABELS } from "@/lib/stories/fields";
import { getSharedStory } from "@/lib/stories/queries";

import { CopyLinkButton } from "./copy-link-button";
import { StartRoomForm } from "./start-room-form";

export const metadata: Metadata = { title: "작품 · Loom" };

/**
 * 작품 보기. 내 작품이면 수정·공유 안내를, 남의 링크 공유 작품이면 표시용 정보만 보여 준다.
 * "대화 시작"(M1-4)은 내 작품과 기본(공식) 작품(M2.5-1)에 있다. 기본 작품은 수정·원작 기억 버튼이 없다(DB도 막음).
 * 링크 공유 작품으로 남이 대화하는 것은 아직 열지 않았다
 * (남의 작품의 프롬프트용 칸이 프롬프트 검사기로 보이게 되는 문제, docs/작업기록/M1-4 참고).
 * 기본 작품은 숨길 설정이 없어(모두에게 같은 튜토리얼) 이 문제가 없다.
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
  const { user, profile } = await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const story = await getSharedStory(id);
  if (!story) notFound();

  // 인트로는 줄 단위(내레이션 / 나 / 캐릭터). 캐릭터 줄의 이름은 등장 캐릭터(MVP 1명)
  const introLines = parseExampleDialogue(story.intro);
  const charName = story.characters[0]?.name ?? "캐릭터";
  // 대화를 시작할 수 있는 작품: 내 작품, 기본 작품
  const canStart = story.isOwner || story.isOfficial;
  const [personas, rooms] = canStart
    ? await Promise.all([listMyPersonas(user.id), listMyRoomsForStory(user.id, story.id)])
    : [[], []];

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
            <div className="flex shrink-0 gap-2">
              <Button asChild variant="outline" size="sm">
                <Link href={`/stories/${story.id}/canon`}>원작 기억</Link>
              </Button>
              <Button asChild variant="secondary" size="sm">
                <Link href={`/stories/${story.id}/edit`}>수정</Link>
              </Button>
            </div>
          )}
        </div>
        <p className="text-sm text-muted-foreground">
          {story.isOfficial ? (
            "기본 작품 · 누구나 대화할 수 있어요. 설정은 바꿀 수 없어요."
          ) : (
            <>
              만든 사람 {story.ownerNickname}
              {story.isOwner && ` · ${VISIBILITY_LABELS[story.visibility]}`}
            </>
          )}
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

      {canStart ? (
        <StartRoomForm
          storyId={story.id}
          personas={personas}
          defaultPersonaId={pickDefaultPersona(personas)?.id ?? null}
          nickname={profile.nickname}
        />
      ) : (
        <p className="rounded-lg border border-dashed p-4 text-sm text-muted-foreground">
          링크로 받은 작품으로 대화하는 기능은 아직 준비 중이에요.
        </p>
      )}

      {/* 대화 시작 → 뒤로 가기로 돌아오면 "이어서 대화하기"를 새로 읽는다 */}
      <RefreshOnReturn />
      {rooms.length > 0 && (
        <section className="flex flex-col gap-2" aria-labelledby="story-rooms">
          <h2 id="story-rooms" className="font-semibold">
            이어서 대화하기
          </h2>
          <ul className="flex flex-col divide-y rounded-lg border">
            {rooms.map((r) => (
              <li key={r.id}>
                <Link
                  href={`/rooms/${r.id}`}
                  className="flex items-center justify-between gap-4 p-3 text-sm hover:bg-accent"
                >
                  <span className="truncate">
                    {r.title}
                    <span className="text-muted-foreground">
                      {" "}
                      · 나: {r.personaName ?? profile.nickname}
                    </span>
                  </span>
                  <time
                    dateTime={r.lastMessageAt}
                    className="shrink-0 text-xs text-muted-foreground"
                  >
                    {formatDate(r.lastMessageAt)}
                  </time>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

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

/** 한국 시간 기준 "11월 30일 14:05" */
function formatDate(iso: string): string {
  return new Intl.DateTimeFormat("ko-KR", {
    timeZone: "Asia/Seoul",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(iso));
}
