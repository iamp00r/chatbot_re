import Link from "next/link";
import { Suspense } from "react";

import { signOut } from "@/app/auth/actions";
import { Button } from "@/components/ui/button";
import { RefreshOnReturn } from "@/components/rooms/refresh-on-return";
import { RoomList } from "@/components/rooms/room-list";
import { requireProfile } from "@/lib/auth/dal";
import { listMyRooms } from "@/lib/rooms/queries";
import { listMyStories, listOfficialStories, type StorySummary } from "@/lib/stories/queries";

/** 홈의 "최근 대화"에 보일 방 수. 전체는 /rooms */
const RECENT_ROOMS = 3;

/**
 * 홈(F-EX-1): 인사·메뉴, 최근 대화(M1-11, 방 3개), 기본 작품(M2.5-1, 모두에게 같은 작품), 내 작품(최근에 고친 순).
 * 공개 작품 목록은 공개 기능이 생기면 붙인다.
 */
export default function Home() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-10 px-6 py-12">
      <div className="flex flex-col gap-2">
        <p className="text-sm text-muted-foreground">가칭 · 개발 중</p>
        <h1 className="text-4xl font-semibold tracking-tight">Loom</h1>
        <p className="text-lg leading-8 text-muted-foreground">
          기억이 보이고, 고칠 수 있는 AI 캐릭터 채팅.
        </p>
      </div>
      {/* 세션을 읽는 부분만 요청 시점에 스트리밍한다 */}
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <Greeting />
        {/* 채팅방에서 뒤로 가기로 돌아오면 최근 대화를 새로 읽는다(M1-11 검수) */}
        <RefreshOnReturn />
        <RecentRooms />
        <OfficialStories />
        <MyStories />
      </Suspense>
    </main>
  );
}

async function Greeting() {
  const { profile } = await requireProfile();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <p className="mr-2">
        <span className="font-medium">{profile.nickname}</span>님, 반가워요.
      </p>
      <Button asChild variant="secondary" size="sm">
        <Link href="/rooms">내 채팅방</Link>
      </Button>
      <Button asChild variant="secondary" size="sm">
        <Link href="/characters">내 캐릭터</Link>
      </Button>
      <Button asChild variant="secondary" size="sm">
        <Link href="/stories">내 작품</Link>
      </Button>
      <Button asChild variant="secondary" size="sm">
        <Link href="/personas">내 페르소나</Link>
      </Button>
      <Button asChild variant="secondary" size="sm">
        <Link href="/preferences">내 취향</Link>
      </Button>
      <Button asChild variant="secondary" size="sm">
        <Link href="/compare">모델 비교</Link>
      </Button>
      <form action={signOut}>
        <Button type="submit" variant="outline" size="sm">
          로그아웃
        </Button>
      </form>
    </div>
  );
}

async function RecentRooms() {
  const { profile } = await requireProfile();
  // 하나 더 읽어 "전체 보기"를 보일지 정한다
  const rooms = await listMyRooms(RECENT_ROOMS + 1);
  if (rooms.length === 0) return null;

  return (
    <section className="flex flex-col gap-4" aria-labelledby="home-recent-rooms">
      <div className="flex items-center justify-between gap-4">
        <h2 id="home-recent-rooms" className="text-lg font-semibold">
          최근 대화
        </h2>
        {rooms.length > RECENT_ROOMS && (
          <Button asChild variant="ghost" size="sm">
            <Link href="/rooms">전체 보기</Link>
          </Button>
        )}
      </div>
      <RoomList rooms={rooms.slice(0, RECENT_ROOMS)} myName={profile.nickname} />
    </section>
  );
}

async function OfficialStories() {
  await requireProfile();
  const stories = await listOfficialStories();
  if (stories.length === 0) return null;

  return (
    <section className="flex flex-col gap-4" aria-labelledby="home-official-stories">
      <div className="flex flex-col gap-1">
        <h2 id="home-official-stories" className="text-lg font-semibold">
          기본 작품
        </h2>
        <p className="text-sm text-muted-foreground">
          캐릭터를 만들지 않아도 바로 대화해 볼 수 있어요.
        </p>
      </div>
      <StoryCards stories={stories} />
    </section>
  );
}

async function MyStories() {
  const { user } = await requireProfile();
  const stories = await listMyStories(user.id);

  return (
    <section className="flex flex-col gap-4" aria-labelledby="home-my-stories">
      <div className="flex items-center justify-between gap-4">
        <h2 id="home-my-stories" className="text-lg font-semibold">
          내 작품
        </h2>
        <Button asChild size="sm">
          <Link href="/stories/new">새 작품</Link>
        </Button>
      </div>
      {stories.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          아직 작품이 없어요. 캐릭터를 만들고 작품을 만들면 여기서 바로 대화를 시작할 수 있어요.
        </p>
      ) : (
        <StoryCards stories={stories} />
      )}
    </section>
  );
}

function StoryCards({ stories }: { stories: StorySummary[] }) {
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {stories.map((s) => (
        <li key={s.id}>
          <Link
            href={`/stories/${s.id}`}
            className="flex h-full items-center gap-3 rounded-lg border p-4 hover:bg-accent"
          >
            <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full border bg-muted text-sm text-muted-foreground">
              {s.character?.avatarUrl ? (
                // Supabase Storage 공개 주소. 프로젝트 주소가 환경마다 달라 next/image 대신 img
                // eslint-disable-next-line @next/next/no-img-element
                <img src={s.character.avatarUrl} alt="" className="size-full object-cover" />
              ) : (
                (s.character?.name.slice(0, 1) ?? "?")
              )}
            </span>
            <span className="flex min-w-0 flex-col">
              <span className="truncate font-medium">{s.title}</span>
              <span className="truncate text-sm text-muted-foreground">
                {s.characters.length > 0
                  ? s.characters.map((c) => c.name).join(", ")
                  : "등장인물 없음"}
                {s.description ? ` · ${s.description}` : ""}
              </span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
