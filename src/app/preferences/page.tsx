import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { PreferenceControls } from "@/components/preferences/preference-controls";
import { requireProfile } from "@/lib/auth/dal";
import {
  AXIS_LABEL,
  DEFAULT_STYLE,
  LEVEL_LABEL,
  levelOf,
  STYLE_AXIS_SCOPE,
  TEMPERATURE_AXIS_ENABLED,
  type StyleAxis,
  type StyleValues,
} from "@/lib/chat/explore";
import { describeFeedback } from "@/lib/chat/feedback-view";
import {
  computePreferences,
  DEFAULT_TARGET_CHARS,
  PREFERENCE_WINDOW,
  ROOM_STYLE_WINDOW,
  type FeedbackKind,
} from "@/lib/chat/preferences";
import { listFeedbackEvents, PREFERENCE_KINDS } from "@/lib/chat/turn";
import { formatRoomTime } from "@/lib/rooms/time";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "내 취향 · Loom" };

/** 화면에 보일 최근 기록 수 */
const RECENT = 30;

/**
 * 내 취향(M1-16): 대화에서 보인 반응(고른 답·고친 답·지운 답·되감기·OOC)으로 잡은 선호와 그 근거.
 * 켜 두면 다음 답의 프롬프트(넛지)에 들어간다. 프롬프트 검사기로 실제로 들어간 글을 볼 수 있다.
 */
export default function PreferencesPage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-1">
        <Link href="/" className="text-sm text-muted-foreground hover:underline">
          ← 홈
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">내 취향</h1>
        <p className="text-sm text-muted-foreground">
          다시 생성해서 고른 답, 고친 답, &lt;OOC&gt;로 한 부탁을 보고 답의 길이·전개 속도·묘사와
          대사 비율·랜덤 정도·형식·지문 말투를 맞춰요. 모든 채팅방에 함께 적용돼요.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <Preferences />
      </Suspense>
    </main>
  );
}

const COUNT_LABEL: [FeedbackKind, string][] = [
  ["pick", "고른 답"],
  ["edit", "고친 메시지"],
  ["delete", "지운 답"],
  ["rewind", "되감기"],
  ["ooc", "OOC 요청"],
];

async function Preferences() {
  const { user } = await requireProfile();
  const supabase = await createClient();
  const [{ data: profile }, events, signals] = await Promise.all([
    supabase.from("profiles").select("learn_preferences").eq("id", user.id).maybeSingle(),
    listFeedbackEvents(supabase, user.id, { limit: 200 }),
    // 계산은 생성 API(loadPreferences)와 같은 재료로. 꺼져 있어도 무엇이 잡혔는지는 보여 준다
    listFeedbackEvents(supabase, user.id, {
      kinds: [...PREFERENCE_KINDS],
      limit: PREFERENCE_WINDOW,
    }),
  ]);
  const enabled = profile?.learn_preferences !== false;
  const learned = computePreferences(signals);
  const counts = Object.fromEntries(COUNT_LABEL.map(([k]) => [k, 0])) as Record<
    FeedbackKind,
    number
  >;
  for (const e of events) counts[e.kind] += 1;
  const lengthSources = learned.lengthSignals.reduce<Record<string, number>>((acc, s) => {
    acc[s.kind] = (acc[s.kind] ?? 0) + 1;
    return acc;
  }, {});
  const { quotes, plain } = learned.dialogueVotes;
  const axisPicks = learned.styleSignals.reduce<Partial<Record<StyleAxis, number>>>((acc, s) => {
    acc[s.axis] = (acc[s.axis] ?? 0) + 1;
    return acc;
  }, {});
  // 랜덤 정도 축을 끄면(TEMPERATURE_AXIS_ENABLED) 목록에서 빼고 따로 한 줄로 알린다
  const axes = STYLE_AXES.filter((a) => a !== "temperature" || TEMPERATURE_AXIS_ENABLED);
  const userAxes = axes.filter((a) => STYLE_AXIS_SCOPE[a] === "user");
  const roomAxes = axes.filter((a) => STYLE_AXIS_SCOPE[a] === "room");
  const offAxes = axes.filter((a) => STYLE_AXIS_SCOPE[a] === "off");
  // 방마다 배우는 축: 생성 API와 같이 방마다 최근 고른 답(ROOM_STYLE_WINDOW)으로 계산. 옮겨 간 방만, 최근 방부터
  const picksByRoom = new Map<string, typeof events>();
  for (const e of events) {
    if (e.kind !== "pick") continue;
    picksByRoom.set(e.roomId, [...(picksByRoom.get(e.roomId) ?? []), e]);
  }
  const roomStyles = [...picksByRoom.entries()]
    .map(([id, picks]) => {
      const p = computePreferences([], { id, events: picks.slice(-ROOM_STYLE_WINDOW) });
      const moved = p.styleSignals.filter((s) => roomAxes.includes(s.axis));
      return { id, style: p.style, moved: moved.length, last: picks.at(-1)!.createdAt };
    })
    .filter((r) => r.moved > 0)
    .sort((a, b) => b.last.localeCompare(a.last))
    .slice(0, ROOM_LIST);
  const recent = events.slice(-RECENT).reverse();
  const now = new Date();

  return (
    <div className="flex flex-col gap-8">
      <PreferenceControls enabled={enabled} total={events.length} />

      <section className={`flex flex-col gap-3 ${enabled ? "" : "opacity-60"}`}>
        <h2 className="font-medium">지금 잡힌 취향{enabled ? "" : " (꺼져 있어 쓰지 않음)"}</h2>
        <dl className="grid grid-cols-[auto_1fr] gap-x-6 gap-y-3 rounded-lg border p-4 text-sm">
          <dt className="text-muted-foreground">답 길이</dt>
          <dd>
            <span className="font-medium" data-testid="pref-length">
              {learned.targetChars.toLocaleString("ko-KR")}자 안팎
            </span>
            <span className="block text-muted-foreground">
              {learned.lengthSignals.length === 0
                ? `기본값(${DEFAULT_TARGET_CHARS}자). 다시 생성한 후보 중 길이만 바꾼 답을 고르면 옮겨 가요.`
                : `기본 ${DEFAULT_TARGET_CHARS}자에서 옮김 — 고른 답 ${lengthSources.pick ?? 0}번, 고친 답 ${lengthSources.edit ?? 0}번, OOC ${lengthSources.ooc ?? 0}번`}
            </span>
          </dd>
          {userAxes.map((axis) => (
            <AxisRow
              key={axis}
              axis={axis}
              value={axisValue(axis, learned.style)}
              picks={axisPicks[axis] ?? 0}
            />
          ))}
          {roomAxes.length > 0 && (
            <>
              <dt className="text-muted-foreground">
                {roomAxes.map((a) => AXIS_LABEL[a]).join(" · ")}
              </dt>
              <dd>
                <span className="block text-muted-foreground">
                  채팅방마다 따로 배워요(장면마다 원하는 게 달라서). 그 방에서 이 축만 바꾼 후보를
                  고르면 옮겨 가요.
                </span>
                {roomStyles.length === 0 ? (
                  <span className="font-medium">아직 모든 방이 기본값</span>
                ) : (
                  <ul className="mt-1 flex flex-col gap-1">
                    {roomStyles.map((r) => (
                      <li key={r.id} data-testid="pref-room-style">
                        <Link href={`/rooms/${r.id}`} className="hover:underline">
                          {roomAxes
                            .map((a) => `${AXIS_LABEL[a]} ${axisValue(a, r.style)}`)
                            .join(" · ")}
                        </Link>
                        <span className="text-xs text-muted-foreground">
                          {" "}
                          · {formatRoomTime(r.last, now)}
                        </span>
                      </li>
                    ))}
                  </ul>
                )}
              </dd>
            </>
          )}
          {!TEMPERATURE_AXIS_ENABLED && (
            <>
              <dt className="text-muted-foreground">{AXIS_LABEL.temperature}</dt>
              <dd className="text-muted-foreground" data-testid="pref-temperature">
                쓰지 않아요(모델 기본값). 높이면 답에 영어·한자가 섞였어요.
              </dd>
            </>
          )}
          {offAxes.length > 0 && (
            <>
              <dt className="text-muted-foreground">
                {offAxes.map((a) => AXIS_LABEL[a]).join(" · ")}
              </dt>
              <dd className="text-muted-foreground">
                다시 생성 후보로 보여 주기만 하고 배우지 않아요.
              </dd>
            </>
          )}
          <dt className="text-muted-foreground">대사 형식</dt>
          <dd>
            <span className="font-medium">
              {quotes > plain ? "큰따옴표" : quotes < plain ? "따옴표 없이" : "대화에서 감지"}
            </span>
            <span className="block text-muted-foreground">
              고친 답에서 따옴표를 넣은 {quotes}번 · 뺀 {plain}번. 최근 내 메시지의 형식과 함께
              봐요.
            </span>
          </dd>
          <dt className="text-muted-foreground">지문 말투</dt>
          <dd>
            <span className="font-medium">
              {learned.narration === "polite" ? "존댓말('-습니다'·'-요')" : "평서체('-다')"}
            </span>
            <span className="block text-muted-foreground">
              고친 답에서 존댓말 지문을 늘린 {learned.narrationVotes.polite}번 · 줄인{" "}
              {learned.narrationVotes.plain}번
            </span>
          </dd>
        </dl>
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="font-medium">반응 기록</h2>
        <p className="text-sm text-muted-foreground">
          {COUNT_LABEL.map(([k, label]) => `${label} ${counts[k]}`).join(" · ")}
        </p>
        {recent.length === 0 ? (
          <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
            아직 기록이 없어요. 채팅에서 답을 다시 생성해 고르거나, 답을 고치면 여기에 쌓여요.
          </p>
        ) : (
          <ul className="flex flex-col divide-y rounded-lg border" data-testid="feedback-list">
            {recent.map((e) => {
              const line = describeFeedback(e);
              const diff = e.kind === "edit" && e.beforeText && e.afterText;
              return (
                <li key={e.id} className="flex flex-col gap-1 p-3 text-sm">
                  <div className="flex items-baseline gap-2">
                    <span className="shrink-0 rounded-full border px-2 py-0.5 text-xs">
                      {line.label}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{line.text}</span>
                    <time className="shrink-0 text-xs text-muted-foreground">
                      {formatRoomTime(e.createdAt, now)}
                    </time>
                  </div>
                  {diff && (
                    <details className="text-muted-foreground">
                      <summary className="cursor-pointer text-xs">원문과 고친 글 보기</summary>
                      <div className="mt-2 grid gap-2 sm:grid-cols-2">
                        <p className="rounded border p-2 whitespace-pre-wrap">{e.beforeText}</p>
                        <p className="rounded border p-2 whitespace-pre-wrap text-foreground">
                          {e.afterText}
                        </p>
                      </div>
                    </details>
                  )}
                  {e.roomId && (
                    <Link
                      href={`/rooms/${e.roomId}`}
                      className="text-xs text-muted-foreground hover:underline"
                    >
                      채팅방 열기
                    </Link>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </section>
    </div>
  );
}

const STYLE_AXES: StyleAxis[] = ["pace", "dialogue", "temperature"];
/** "내 취향"에 보일 방 수 */
const ROOM_LIST = 5;

function axisValue(axis: StyleAxis, style: StyleValues): string {
  if (axis === "temperature") return style.temperature.toFixed(2);
  return `${LEVEL_LABEL[axis][levelOf(style[axis])]} (${style[axis].toFixed(2)})`;
}

const AXIS_HINT: Record<StyleAxis, string> = {
  pace: "-1 장면에 머물기 ~ 1 한 걸음 진행. ±0.5를 넘으면 답에 반영돼요",
  dialogue: "-1 묘사 위주 ~ 1 대사 위주. ±0.5를 넘으면 답에 반영돼요",
  temperature:
    "모델의 랜덤 정도(0.7~1.3). 높을수록 뜻밖의 전개. Claude는 받지 않아 Gemini에만 적용",
};

function AxisRow({ axis, value, picks }: { axis: StyleAxis; value: string; picks: number }) {
  const base = axis === "temperature" ? DEFAULT_STYLE.temperature.toFixed(1) : "0";
  return (
    <>
      <dt className="text-muted-foreground">{AXIS_LABEL[axis]}</dt>
      <dd>
        <span className="font-medium" data-testid={`pref-${axis}`}>
          {value}
        </span>
        <span className="block text-muted-foreground">
          {picks === 0
            ? `기본값(${base}). 다시 생성한 후보 중 이 축만 바꾼 답을 고르면 옮겨 가요.`
            : `고른 답 ${picks}번으로 옮김. ${AXIS_HINT[axis]}`}
        </span>
      </dd>
    </>
  );
}
