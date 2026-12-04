/**
 * M2-13 추출 정밀도 검수표 만들기. 평가 실행 원자료(`eval/reports/<label>.json`)의 자동 추출 기억에서
 * 표본 N개(기본 50)를 고르게 뽑아 마크다운 표로 쓴다. 사람이 "판정" 칸에 O/X를 적는다.
 *
 *   pnpm eval:review -- --label v1 [--n 50]
 *
 * 판정 기준(정밀도): 근거 대화가 그 내용을 뒷받침하고(지어낸 것 없음), 대상(누구/무엇에 관한)이 맞고,
 * 나중에 다시 쓸 만한 정보면 O. 하나라도 틀리면 X.
 * 자동 지표(대상 누락): 기억 문장에 나오는 인물·장소 이름이 대상에 빠졌는지 — 그래프 검수(묶음 D)에서 본 문제.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";

import type { ExtractedMemory } from "./lib/replay";
import { missingSubjects, sampleEvenly } from "./lib/extract-stats";

const ROOT = join(import.meta.dirname, "..");
const { values: args } = parseArgs({
  // `pnpm eval -- --label x`처럼 넘긴 "--"는 버린다
  args: process.argv.slice(2).filter((a) => a !== "--"),
  options: {
    label: { type: "string" },
    n: { type: "string", default: "50" },
  },
});
if (!args.label) throw new Error("--label이 필요합니다(eval/reports/<label>.json).");

type Raw = { label: string; extracted: Record<string, ExtractedMemory[]> };
const raw = JSON.parse(readFileSync(join(ROOT, `eval/reports/${args.label}.json`), "utf8")) as Raw;

const all = Object.entries(raw.extracted).flatMap(([scenario, mems]) =>
  mems.map((m) => ({ scenario, m, missing: missingSubjects(m, mems) })),
);
const picked = sampleEvenly(all, Number(args.n) || 50);
const missingRate = all.length ? all.filter((x) => x.missing.length).length / all.length : 0;

const esc = (s: string) => s.replace(/\|/g, "\\|").replace(/\n+/g, " ");
const lines = [
  `# 추출 검수표 — ${raw.label}`,
  "",
  `자동 추출 기억 ${all.length}개 중 ${picked.length}개(시나리오·순서를 고르게). 판정 칸에 O/X를 적는다.`,
  "",
  "판정 기준: 근거 대화가 내용을 뒷받침하고(지어낸 것 없음), 대상이 맞고, 나중에 다시 쓸 만하면 O.",
  "",
  `자동 지표 — 대상 누락(문장 속 이름이 대상에 없음): ${all.filter((x) => x.missing.length).length}/${all.length} (${Math.round(missingRate * 100)}%)`,
  "",
  "| # | 시나리오 | 종류 | 기억 | 대상 | 근거 대화 | 대상 누락 | 판정 | 메모 |",
  "|---|---|---|---|---|---|---|---|---|",
  ...picked.map(({ scenario, m, missing }, i) =>
    [
      "",
      String(i + 1),
      scenario,
      m.kind,
      esc(m.content),
      esc(m.subjects.join(", ")),
      esc(m.sources.map((s) => `[${s.seq}] ${s.speaker}: ${s.content}`).join(" / ")),
      missing.join(", ") || "",
      "",
      "",
      "",
    ]
      .join(" | ")
      .trim(),
  ),
  "",
];
const out = join(ROOT, `eval/reports/${raw.label}-extract-review.md`);
writeFileSync(out, lines.join("\n"));
console.log(`✔ ${out}`);
