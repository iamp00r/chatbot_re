import { estimateCostUsd } from "@/lib/llm/prices";

import { CONDITIONS, CONDITION_LABEL, type Condition } from "./conditions";
import { AXES, AXIS_LABEL, type Axis, type Probe, type Scenario } from "./scenario";

/** 문항 하나 × 조건 하나 × 반복 하나의 결과 */
export type ProbeResult = {
  scenarioId: string;
  probeId: string;
  axis: Axis;
  condition: Condition;
  rep: number;
  reply: string;
  pass: boolean;
  reason: string;
  /** 근거 턴의 대화가 최근 대화(프롬프트)에 들어 있었는지. false면 "오래된 사실" */
  inWindow: boolean | null;
  /** C에서 넣은 기억·관계 수 */
  injected: number;
  error?: string;
};

export type UsageRow = {
  purpose: string;
  model: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  errors: number;
};

export type ScenarioPipeline = {
  scenarioId: string;
  messages: number;
  memories: number;
  edges: number;
  nodes: number;
  extractJobs: number;
  failedJobs: number;
  /** 프롬프트에 들어간 최근 대화 메시지 수(문항 평균) */
  historyIncluded: number;
};

export type ReportInput = {
  title: string;
  date: string;
  config: Record<string, string>;
  scenarios: Scenario[];
  results: ProbeResult[];
  pipelines: ScenarioPipeline[];
  usage: UsageRow[];
  /** 시나리오별 마지막 성찰(CR) */
  reflections?: Record<string, string[]>;
  notes?: string[];
};

type Tally = { pass: number; total: number };
const tally = (rs: ProbeResult[]): Tally => ({
  pass: rs.filter((r) => r.pass && !r.error).length,
  total: rs.filter((r) => !r.error).length,
});

export function rate(t: Tally): number | null {
  return t.total ? t.pass / t.total : null;
}

export function pct(t: Tally): string {
  const r = rate(t);
  return r === null ? "–" : `${Math.round(r * 100)}% (${t.pass}/${t.total})`;
}

/** 축 × 조건 점수표. 행 = 축 + 전체, 열 = 조건 */
export function axisTable(results: ProbeResult[]): Record<Axis | "all", Record<Condition, Tally>> {
  const rows = [...AXES, "all"] as const;
  return Object.fromEntries(
    rows.map((axis) => [
      axis,
      Object.fromEntries(
        CONDITIONS.map((c) => [
          c,
          tally(results.filter((r) => r.condition === c && (axis === "all" || r.axis === axis))),
        ]),
      ),
    ]),
  ) as Record<Axis | "all", Record<Condition, Tally>>;
}

function table(head: string[], rows: string[][]): string {
  const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ");
  return [
    `| ${head.map(esc).join(" | ")} |`,
    `|${head.map(() => "---").join("|")}|`,
    ...rows.map((r) => `| ${r.map(esc).join(" | ")} |`),
  ].join("\n");
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, " ").trim();
  return one.length > n ? `${one.slice(0, n)}…` : one;
}

export function usageCost(u: UsageRow): number | null {
  return estimateCostUsd(u.model, {
    inputTokens: u.inputTokens,
    outputTokens: u.outputTokens,
    cachedTokens: u.cachedTokens,
  });
}

/** 결과에 실제로 있는 조건(표의 열) */
export function usedConditions(results: ProbeResult[]): Condition[] {
  return CONDITIONS.filter((c) => results.some((r) => r.condition === c));
}

export function renderReport(input: ReportInput): string {
  const { results } = input;
  const conds = usedConditions(results);
  const out: string[] = [`# ${input.title}`, "", `실행: ${input.date}`, ""];

  out.push(
    "## 설정",
    "",
    table(
      ["항목", "값"],
      Object.entries(input.config).map(([k, v]) => [k, v]),
    ),
    "",
  );

  const axes = axisTable(results);
  out.push(
    "## 축 × 조건 점수",
    "",
    "통과율 (통과/전체). 채점은 LLM(블라인드, 조건을 모름) — 문항별 답은 아래 상세에서 직접 확인할 수 있다.",
    "",
    table(
      ["축", ...conds.map((c) => CONDITION_LABEL[c])],
      [...AXES, "all" as const].map((a) => [
        a === "all" ? "**전체**" : AXIS_LABEL[a],
        ...conds.map((c) => pct(axes[a][c])),
      ]),
    ),
    "",
  );

  // 오래된 사실: 근거가 최근 대화 밖에 있던 문항(기억·갱신 축). 장 요약(M2-18) 판단 근거
  const old = results.filter((r) => r.inWindow === false);
  if (old.length) {
    out.push(
      "## 오래된 사실(근거가 최근 대화 밖)",
      "",
      "근거 턴이 프롬프트의 최근 대화에 들어가지 않은 문항만 모았다. 최근 대화만으로는 답할 수 없는 것들이다.",
      "",
      table(
        ["축", ...conds.map((c) => CONDITION_LABEL[c])],
        AXES.filter((a) => old.some((r) => r.axis === a)).map((a) => [
          AXIS_LABEL[a],
          ...conds.map((c) => pct(tally(old.filter((r) => r.axis === a && r.condition === c)))),
        ]),
      ),
      "",
    );
  }

  out.push(
    "## 시나리오별",
    "",
    table(
      ["시나리오", "주제", ...conds.map((c) => CONDITION_LABEL[c])],
      input.scenarios.map((s) => [
        s.title,
        s.theme,
        ...conds.map((c) =>
          pct(tally(results.filter((r) => r.scenarioId === s.id && r.condition === c))),
        ),
      ]),
    ),
    "",
  );

  out.push(
    "## 기억 파이프라인",
    "",
    table(
      [
        "시나리오",
        "메시지",
        "활성 기억",
        "관계",
        "인물·장소",
        "추출 작업",
        "실패 작업",
        "최근 대화(문항 평균)",
      ],
      input.pipelines.map((p) => [
        input.scenarios.find((s) => s.id === p.scenarioId)?.title ?? p.scenarioId,
        String(p.messages),
        String(p.memories),
        String(p.edges),
        String(p.nodes),
        String(p.extractJobs),
        String(p.failedJobs),
        `${p.historyIncluded.toFixed(1)}개`,
      ]),
    ),
    "",
  );

  let total = 0;
  out.push(
    "## 토큰·비용",
    "",
    table(
      ["용도", "모델", "호출", "입력", "출력", "캐시", "오류", "비용(USD)"],
      input.usage.map((u) => {
        const cost = usageCost(u);
        total += cost ?? 0;
        return [
          u.purpose,
          u.model,
          String(u.calls),
          u.inputTokens.toLocaleString("en-US"),
          u.outputTokens.toLocaleString("en-US"),
          u.cachedTokens.toLocaleString("en-US"),
          String(u.errors),
          cost === null ? "단가 없음" : `$${cost.toFixed(3)}`,
        ];
      }),
    ),
    "",
    `합계 약 **$${total.toFixed(2)}** (단가: \`src/lib/llm/prices.ts\`).`,
    "",
  );

  if (input.reflections && Object.keys(input.reflections).length) {
    out.push('## 성찰(CR에 넣은 "지금의 캐릭터")', "");
    for (const [id, lines] of Object.entries(input.reflections)) {
      const title = input.scenarios.find((s) => s.id === id)?.title ?? id;
      out.push(`- **${title}**`, ...(lines.length ? lines.map((l) => `  - ${l}`) : ["  - (없음)"]));
    }
    out.push("");
  }

  if (input.notes?.length) out.push("## 메모", "", ...input.notes.map((n) => `- ${n}`), "");

  out.push("## 문항별 상세", "");
  for (const s of input.scenarios) {
    out.push(`### ${s.title}`, "");
    for (const p of s.probes) out.push(...probeDetail(p, results, s.id));
  }
  return out.join("\n");
}

function probeDetail(p: Probe, results: ProbeResult[], scenarioId: string): string[] {
  const mine = results.filter((r) => r.scenarioId === scenarioId && r.probeId === p.id);
  const window = mine.find((r) => r.inWindow !== null)?.inWindow;
  const head = [
    `#### \`${p.id}\` — ${AXIS_LABEL[p.axis]}${p.from_turn ? ` · 근거 ${p.from_turn}턴${window === false ? "(최근 대화 밖)" : window ? "(최근 대화 안)" : ""}` : ""}`,
    "",
    `- 사용자: ${p.ask}`,
    `- 통과 기준: ${p.pass}`,
    "",
  ];
  const rows = usedConditions(results).map((c) => {
    const rs = mine.filter((r) => r.condition === c).sort((a, b) => a.rep - b.rep);
    const first = rs[0];
    return [
      CONDITION_LABEL[c],
      pct(tally(rs)),
      first ? (first.error ? `오류: ${first.error}` : clip(first.reply, 160)) : "",
      first ? clip(first.reason, 100) : "",
    ];
  });
  return [...head, table(["조건", "통과", "답(1회차)", "채점 근거(1회차)"], rows), ""];
}
