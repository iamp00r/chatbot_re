import { candidateName, SCORE_FIELDS, type LabelSummary } from "@/lib/compare/compare";

const fmtScore = (v: number | null) => (v === null ? "–" : v.toFixed(2));
const fmtSec = (ms: number | null) => (ms === null ? "–" : `${(ms / 1000).toFixed(2)}초`);
const fmtUsd = (v: number | null) => (v === null ? "단가 없음" : `$${v.toFixed(4)}`);

/** 공개한 뒤의 결과 표(M1-13). 종합 점수가 높은 순 */
export function CompareResults({ summaries }: { summaries: LabelSummary[] }) {
  const sorted = [...summaries].sort((a, b) => (b.overall ?? -1) - (a.overall ?? -1));
  return (
    <section aria-label="비교 결과" className="flex flex-col gap-2">
      <h2 className="font-semibold">결과</h2>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm whitespace-nowrap">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="px-3 py-2">순위</th>
              <th className="px-3 py-2">모델</th>
              {SCORE_FIELDS.map((f) => (
                <th key={f.key} className="px-3 py-2 whitespace-nowrap">
                  {f.label}
                </th>
              ))}
              <th className="px-3 py-2">종합</th>
              <th className="px-3 py-2 whitespace-nowrap">첫 글자</th>
              <th className="px-3 py-2 whitespace-nowrap">전체</th>
              <th className="px-3 py-2 whitespace-nowrap">출력 토큰</th>
              <th className="px-3 py-2">비용(합계)</th>
              <th className="px-3 py-2">오류</th>
            </tr>
          </thead>
          <tbody>
            {sorted.map((s, i) => (
              <tr key={s.label} className="border-t">
                <td className="px-3 py-2">{i + 1}</td>
                <td className="px-3 py-2 whitespace-nowrap">
                  <span className="font-medium">{s.label}</span> · {candidateName(s.model)}
                </td>
                {SCORE_FIELDS.map((f) => (
                  <td key={f.key} className="px-3 py-2">
                    {fmtScore(s.scores[f.key])}
                  </td>
                ))}
                <td className="px-3 py-2 font-semibold">{fmtScore(s.overall)}</td>
                <td className="px-3 py-2">{fmtSec(s.avgTtftMs)}</td>
                <td className="px-3 py-2">{fmtSec(s.avgTotalMs)}</td>
                <td className="px-3 py-2">{s.avgOutputTokens ?? "–"}</td>
                <td className="px-3 py-2 whitespace-nowrap">{fmtUsd(s.costUsd)}</td>
                <td className="px-3 py-2">
                  {s.errors} / {s.replies}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="text-xs text-muted-foreground">
        점수는 매긴 답만의 평균, 시간·토큰은 오류 없는 답의 평균이에요. 비용은 토큰 기록 ×
        단가표(src/lib/llm/prices.ts)로 계산한 예상값이에요.
      </p>
    </section>
  );
}
