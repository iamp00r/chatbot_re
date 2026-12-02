import {
  candidateName,
  SCORE_FIELDS,
  type LabelChecks,
  type LabelSummary,
} from "@/lib/compare/compare";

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

const KIND_LABEL = {
  impersonation: "대사 도용 의심",
  quote: "따옴표 대사",
  honorific: "존댓말 지문",
};

/**
 * 답 자동 검사(M1-14). 프롬프트 튜닝의 전·후를 같은 잣대로 잰다. 휴리스틱이라 예시를 함께 보여 준다
 * (특히 "대사 도용 의심"은 사람이 판단한다).
 */
export function CompareChecks({ checks }: { checks: LabelChecks[] }) {
  return (
    <section aria-label="자동 검사" className="flex flex-col gap-2">
      <h2 className="font-semibold">자동 검사</h2>
      <div className="overflow-x-auto rounded-lg border">
        <table className="w-full text-sm whitespace-nowrap">
          <thead className="bg-muted/50 text-left">
            <tr>
              <th className="px-3 py-2">모델</th>
              <th className="px-3 py-2">답</th>
              <th className="px-3 py-2">평균 글자</th>
              <th className="px-3 py-2">대사 도용 의심</th>
              <th className="px-3 py-2">따옴표 대사</th>
              <th className="px-3 py-2">존댓말 지문</th>
              <th className="px-3 py-2">반복 표현(답당)</th>
              <th className="px-3 py-2">자주 나온 표현</th>
            </tr>
          </thead>
          <tbody>
            {checks.map(({ label, model, checks: c }) => (
              <tr key={label} className="border-t align-top">
                <td className="px-3 py-2">
                  <span className="font-medium">{label}</span> · {candidateName(model)}
                </td>
                <td className="px-3 py-2">{c.replies}</td>
                <td className="px-3 py-2">{c.avgChars ?? "–"}</td>
                <td className="px-3 py-2">{c.repliesWithImpersonation}개 답</td>
                <td className="px-3 py-2">{c.repliesWithQuotes}개 답</td>
                <td className="px-3 py-2">
                  {c.honorificNarration} / {c.narrationSentences}문장
                </td>
                <td className="px-3 py-2">{c.avgRepeatedPhrases ?? "–"}</td>
                <td className="px-3 py-2 whitespace-normal">
                  {c.topPhrases.length === 0
                    ? "–"
                    : c.topPhrases.map((p) => `${p.phrase} ×${p.replies}`).join(", ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {checks.some((c) => c.checks.examples.length > 0) && (
        <details className="rounded-lg border px-3 py-2 text-sm">
          <summary className="cursor-pointer">걸린 예시 보기</summary>
          <ul className="mt-2 flex flex-col gap-1">
            {checks.flatMap(({ label, checks: c }) =>
              c.examples.map((e, i) => (
                <li key={`${label}-${e.kind}-${i}`} className="whitespace-normal">
                  <span className="text-muted-foreground">
                    {label} · {e.turn}턴 · {KIND_LABEL[e.kind]}:
                  </span>{" "}
                  {e.text}
                </li>
              )),
            )}
          </ul>
        </details>
      )}
      <p className="text-xs text-muted-foreground">
        반복 표현은 지문의 두 어절 표현 중 바로 앞 두 답에 이미 나온 것의 수예요. 자주 나온 표현은
        답 3개 이상에 나온 것이에요. 대사 도용 의심은 내 이름으로 시작하는 대사 줄이나 내가 주어인
        지문이라, 예시를 보고 판단해 주세요.
      </p>
    </section>
  );
}
