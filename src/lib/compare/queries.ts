import "server-only";

import { createClient } from "@/lib/supabase/server";

import type { CompareReplyRow, ScoreKey } from "./compare";

/**
 * 모델 비교 읽기(M1-13). 사용자 JWT의 Supabase 클라이언트로 읽으므로 RLS(내 비교만)가 적용된다.
 * 이 결과에는 모델 이름이 들어 있다. 공개 전에는 화면(클라이언트)으로 넘기기 전에 빼야 한다(`toBlindView`).
 */

export type ComparisonRow = {
  id: string;
  scenarioId: string;
  models: string[];
  revealedAt: string | null;
  createdAt: string;
};

export type ComparisonListItem = ComparisonRow & { turns: number };

export type ComparisonDetail = ComparisonRow & {
  turns: { turn: number; userContent: string }[];
  replies: (CompareReplyRow & { note: string | null })[];
};

type DbComparison = {
  id: string;
  scenario_id: string;
  models: string[];
  revealed_at: string | null;
  created_at: string;
};

const toRow = (c: DbComparison): ComparisonRow => ({
  id: c.id,
  scenarioId: c.scenario_id,
  models: c.models,
  revealedAt: c.revealed_at,
  createdAt: c.created_at,
});

export async function listMyComparisons(userId: string): Promise<ComparisonListItem[]> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("model_comparisons")
    .select("id, scenario_id, models, revealed_at, created_at")
    .eq("owner_id", userId)
    .order("created_at", { ascending: false })
    .limit(50);
  if (error) throw new Error(`비교 목록을 읽지 못했습니다: ${error.message}`);
  const rows = (data ?? []) as DbComparison[];
  if (rows.length === 0) return [];
  const { data: turns, error: turnError } = await supabase
    .from("comparison_turns")
    .select("comparison_id, turn")
    .in(
      "comparison_id",
      rows.map((r) => r.id),
    );
  if (turnError) throw new Error(`비교 목록을 읽지 못했습니다: ${turnError.message}`);
  const count = new Map<string, number>();
  for (const t of (turns ?? []) as { comparison_id: string }[]) {
    count.set(t.comparison_id, (count.get(t.comparison_id) ?? 0) + 1);
  }
  return rows.map((r) => ({ ...toRow(r), turns: count.get(r.id) ?? 0 }));
}

export async function getMyComparison(
  userId: string,
  id: string,
): Promise<ComparisonDetail | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("model_comparisons")
    .select("id, scenario_id, models, revealed_at, created_at")
    .eq("id", id)
    .eq("owner_id", userId)
    .maybeSingle();
  if (error) throw new Error(`비교를 읽지 못했습니다: ${error.message}`);
  if (!data) return null;

  const [turns, replies] = await Promise.all([
    supabase
      .from("comparison_turns")
      .select("turn, user_content")
      .eq("comparison_id", id)
      .order("turn", { ascending: true }),
    supabase
      .from("comparison_replies")
      .select(
        "turn, label, model, content, error, ttft_ms, total_ms, input_tokens, output_tokens, cached_tokens, score_character, score_length, score_immersion, score_speed, note",
      )
      .eq("comparison_id", id)
      .order("turn", { ascending: true }),
  ]);
  if (turns.error) throw new Error(`비교를 읽지 못했습니다: ${turns.error.message}`);
  if (replies.error) throw new Error(`비교를 읽지 못했습니다: ${replies.error.message}`);

  type DbReply = {
    turn: number;
    label: string;
    model: string;
    content: string;
    error: string | null;
    ttft_ms: number | null;
    total_ms: number | null;
    input_tokens: number | null;
    output_tokens: number | null;
    cached_tokens: number | null;
    note: string | null;
  } & Record<ScoreKey, number | null>;

  return {
    ...toRow(data as DbComparison),
    turns: ((turns.data ?? []) as { turn: number; user_content: string }[]).map((t) => ({
      turn: t.turn,
      userContent: t.user_content,
    })),
    replies: ((replies.data ?? []) as DbReply[])
      .map((r) => ({
        turn: r.turn,
        label: r.label,
        model: r.model,
        content: r.content,
        error: r.error,
        ttftMs: r.ttft_ms,
        totalMs: r.total_ms,
        inputTokens: r.input_tokens,
        outputTokens: r.output_tokens,
        cachedTokens: r.cached_tokens,
        score_character: r.score_character,
        score_length: r.score_length,
        score_immersion: r.score_immersion,
        score_speed: r.score_speed,
        note: r.note,
      }))
      .sort((a, b) => a.turn - b.turn || a.label.localeCompare(b.label)),
  };
}
