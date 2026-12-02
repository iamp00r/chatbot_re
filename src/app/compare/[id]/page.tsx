import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { CompareBoard, type BoardReply } from "@/components/compare/compare-board";
import { CompareChecks, CompareResults } from "@/components/compare/compare-results";
import { requireProfile } from "@/lib/auth/dal";
import { summarize, summarizeChecks } from "@/lib/compare/compare";
import { getMyComparison } from "@/lib/compare/queries";
import { getScenario } from "@/lib/compare/scenarios";

export const metadata: Metadata = { title: "모델 비교 · Loom" };

/** 한 턴에 후보 여럿을 끝까지 받아야 해서 기본 제한보다 길게 둔다(서버 액션도 이 페이지 설정을 따른다) */
export const maxDuration = 60;

export default function ComparisonPage({ params }: PageProps<"/compare/[id]">) {
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 px-4 py-8 sm:px-6">
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <Comparison params={params} />
      </Suspense>
    </main>
  );
}

async function Comparison({ params }: { params: Promise<{ id: string }> }) {
  const { user } = await requireProfile();
  const { id } = await params;
  if (!z.uuid().safeParse(id).success) notFound();
  const comparison = await getMyComparison(user.id, id);
  if (!comparison) notFound();
  const scenario = getScenario(comparison.scenarioId);
  if (!scenario) notFound();

  const revealed = comparison.revealedAt !== null;
  // 공개 전에는 모델 이름을 화면(클라이언트)으로 보내지 않는다. 공급사 오류 글에도 모델 이름이 들어 있을 수 있어 가린다
  const replies: BoardReply[] = comparison.replies.map((r) => ({
    turn: r.turn,
    label: r.label,
    model: revealed ? r.model : null,
    content: r.content,
    error: r.error
      ? revealed
        ? r.error
        : "답을 받지 못했어요(오류 내용은 공개 뒤에 보여요)"
      : null,
    ttftMs: r.ttftMs,
    totalMs: r.totalMs,
    outputTokens: r.outputTokens,
    score_character: r.score_character,
    score_length: r.score_length,
    score_immersion: r.score_immersion,
    score_speed: r.score_speed,
    note: r.note,
  }));

  return (
    <>
      <header className="flex flex-col gap-1 border-b pb-4">
        <Link href="/compare" className="text-sm text-muted-foreground hover:underline">
          ← 모델 비교
        </Link>
        <h1 className="text-xl font-semibold tracking-tight">{scenario.title}</h1>
        <p className="text-sm text-muted-foreground">{scenario.summary}</p>
        <p className="text-sm text-muted-foreground">
          나: {scenario.user.name} · 캐릭터: {scenario.character.name} · 후보{" "}
          {comparison.models.length}개
        </p>
      </header>
      {revealed && <CompareResults summaries={summarize(comparison.models, comparison.replies)} />}
      {revealed && (
        <CompareChecks
          checks={summarizeChecks(comparison.models, comparison.replies, {
            userName: scenario.user.name,
            charName: scenario.character.name,
          })}
        />
      )}
      <CompareBoard
        comparisonId={comparison.id}
        revealed={revealed}
        labels={comparison.models.map((_, i) => String.fromCharCode(65 + i))}
        intro={scenario.intro}
        characterName={scenario.character.name}
        script={scenario.lines}
        turns={comparison.turns}
        replies={replies}
      />
    </>
  );
}
