import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { NewComparisonButton } from "@/components/compare/new-comparison-button";
import { requireProfile } from "@/lib/auth/dal";
import { candidateName, parseCompareModels, scenarioForCandidates } from "@/lib/compare/compare";
import { listMyComparisons } from "@/lib/compare/queries";
import { getScenario } from "@/lib/compare/scenarios";

export const metadata: Metadata = { title: "모델 비교 · Loom" };

/** 모델 블라인드 비교 목록(M1-13). 공개하기 전에는 어느 이름표가 어떤 모델인지 보여 주지 않는다 */
export default function ComparePage() {
  return (
    <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-8 px-6 py-12">
      <div className="flex flex-col gap-1">
        <Link href="/" className="text-sm text-muted-foreground hover:underline">
          ← 홈
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight">모델 블라인드 비교</h1>
        <p className="text-sm text-muted-foreground">
          같은 대사를 후보 모델 모두에게 보내고, 이름을 가린 답(A·B·C…)에 점수를 매겨요. 다 매기면
          결과를 공개해 어떤 모델이었는지 확인해요.
        </p>
      </div>
      <Suspense fallback={<p className="text-sm text-muted-foreground">불러오는 중…</p>}>
        <Comparisons />
      </Suspense>
    </main>
  );
}

async function Comparisons() {
  const { user } = await requireProfile();
  const items = await listMyComparisons(user.id);
  let candidates: string[] = [];
  let configError: string | null = null;
  try {
    candidates = parseCompareModels(process.env.LLM_COMPARE_MODELS);
  } catch (error) {
    configError = error instanceof Error ? error.message : String(error);
  }

  // 후보에 기억 모양(~mem=)이 있으면 기억 시나리오(M2 묶음 B)
  const scenario = scenarioForCandidates(candidates);

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3 rounded-lg border p-4">
        <div className="flex flex-col gap-1">
          <h2 className="font-medium">시나리오: {scenario.title}</h2>
          <p className="text-sm text-muted-foreground">{scenario.summary}</p>
        </div>
        {configError ? (
          <p className="text-sm text-destructive">후보 설정 오류: {configError}</p>
        ) : (
          <p className="text-sm text-muted-foreground">
            후보 {candidates.length}개: {candidates.map(candidateName).join(", ")} — 이름표는
            비교마다 새로 섞여요.
          </p>
        )}
        <NewComparisonButton disabled={configError !== null} />
      </section>

      {items.length === 0 ? (
        <p className="rounded-lg border border-dashed p-8 text-center text-muted-foreground">
          아직 비교가 없어요.
        </p>
      ) : (
        <ul className="flex flex-col divide-y rounded-lg border">
          {items.map((c) => {
            const total = getScenario(c.scenarioId)?.lines.length ?? 0;
            return (
              <li key={c.id}>
                <Link
                  href={`/compare/${c.id}`}
                  className="flex items-center justify-between gap-4 p-4 hover:bg-muted/50"
                >
                  <div className="flex min-w-0 flex-col">
                    <span className="font-medium">
                      {new Date(c.createdAt).toLocaleString("ko-KR", {
                        timeZone: "Asia/Seoul",
                        dateStyle: "medium",
                        timeStyle: "short",
                      })}
                    </span>
                    <span className="truncate text-sm text-muted-foreground">
                      {c.revealedAt
                        ? `공개됨 · ${c.models.map(candidateName).join(", ")}`
                        : `후보 ${c.models.length}개 · 블라인드`}
                    </span>
                  </div>
                  <span className="shrink-0 text-sm text-muted-foreground">
                    {c.turns} / {total}턴
                  </span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
