"use server";

import { redirect } from "next/navigation";
import { z } from "zod";

import { requireProfile } from "@/lib/auth/dal";
import { checkLimits, dailyTokenLimit } from "@/lib/chat/limits";
import { MAX_OUTPUT_TOKENS } from "@/lib/chat/prompt-builder";
import { getTodayUsage } from "@/lib/chat/turn";
import {
  buildComparePrompt,
  buildLabelHistory,
  labelOf,
  parseCandidate,
  parseCompareModels,
  REASONING_OUTPUT_HEADROOM,
  scenarioForCandidates,
  SCORE_FIELDS,
  shuffle,
} from "@/lib/compare/compare";
import { getMyComparison } from "@/lib/compare/queries";
import { getScenario } from "@/lib/compare/scenarios";
import { errorToText, stream } from "@/lib/llm/gateway";
import { createClient } from "@/lib/supabase/server";

/**
 * 모델 블라인드 비교(M1-13) 서버 액션. 모두 사용자 JWT로 쓰므로 RLS(내 비교만, 공개 전만)가 적용된다.
 * LLM 호출은 게이트웨이(`stream`)를 거쳐 generation_logs에 purpose=compare로 남는다.
 */

export type ActionResult = { error: string | null };

const idSchema = z.uuid();
const MAX_USER_CHARS = 2000;

/** 새 비교: 후보를 섞어 이름표(A, B, …)를 정하고 비교 화면으로 */
export async function createComparison(): Promise<ActionResult> {
  await requireProfile();
  let models: string[];
  try {
    models = shuffle(parseCompareModels(process.env.LLM_COMPARE_MODELS));
  } catch (error) {
    console.error("[compare] 후보 설정 오류", error);
    return { error: `후보 모델 설정이 잘못됐어요: ${errorToText(error)}` };
  }
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("model_comparisons")
    .insert({ scenario_id: scenarioForCandidates(models).id, models })
    .select("id")
    .single();
  if (error || !data) {
    console.error("[compare] 비교 만들기 실패", error);
    return { error: "비교를 시작하지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  redirect(`/compare/${data.id}`);
}

/**
 * 한 턴: 같은 사용자 대사를 모든 후보에 동시에 보내고, 끝까지 받은 답과 측정값을 저장한다.
 * 후보마다 자기 답으로 이어지는 대화(buildLabelHistory)로 프롬프트를 만든다.
 */
export async function runCompareTurn(comparisonId: string, content: string): Promise<ActionResult> {
  const { user } = await requireProfile();
  if (!idSchema.safeParse(comparisonId).success) return { error: "잘못된 요청입니다." };
  const text = content.replace(/\r\n?/g, "\n").trim();
  if (!text) return { error: "보낼 대사를 적어 주세요." };
  if (text.length > MAX_USER_CHARS) return { error: `대사는 ${MAX_USER_CHARS}자까지예요.` };

  const comparison = await getMyComparison(user.id, comparisonId);
  if (!comparison) return { error: "비교를 찾을 수 없어요." };
  if (comparison.revealedAt) return { error: "결과를 공개한 비교에는 더 보낼 수 없어요." };
  const scenario = getScenario(comparison.scenarioId);
  if (!scenario) return { error: "시나리오를 찾을 수 없어요." };
  // 후보는 서버 설정(LLM_COMPARE_MODELS)에 있는 모델만 부른다. 사용자가 DB에 직접 다른 모델 이름을 넣어
  // 운영자의 API 키로 비싼 모델을 부르는 것을 막는다(보안 검토)
  let allowed: Set<string>;
  try {
    allowed = new Set(parseCompareModels(process.env.LLM_COMPARE_MODELS));
  } catch {
    return { error: "후보 모델 설정이 잘못됐어요." };
  }
  if (!comparison.models.every((m) => allowed.has(m))) {
    return { error: "지금 설정에 없는 후보가 들어 있어요. 새 비교를 시작하세요." };
  }

  const turn = (comparison.turns.at(-1)?.turn ?? 0) + 1;
  if (turn > scenario.lines.length) {
    return { error: `${scenario.lines.length}턴을 다 했어요. 결과를 공개해 보세요.` };
  }

  const supabase = await createClient();
  const now = new Date();
  const limit = checkLimits(await getTodayUsage(supabase, now), now, dailyTokenLimit());
  if (!limit.ok && limit.code === "daily_token_limit") return { error: limit.message };

  const { error: turnError } = await supabase
    .from("comparison_turns")
    .insert({ comparison_id: comparisonId, turn, user_content: text });
  if (turnError) {
    console.error("[compare] 턴 저장 실패", turnError);
    return {
      error:
        turnError.code === "23505"
          ? "이미 보낸 턴이에요. 새로고침해 보세요."
          : "대사를 저장하지 못했어요. 잠시 뒤 다시 시도하세요.",
    };
  }

  const turns = [...comparison.turns, { turn, userContent: text }];
  const rows = await Promise.all(
    comparison.models.map(async (model, i) => {
      const label = labelOf(i);
      const { modelId, reasoning, promptVersion, style } = parseCandidate(model);
      const prompt = buildComparePrompt(
        scenario,
        buildLabelHistory(scenario, turns, comparison.replies, label),
        { promptVersion, style },
      );
      let replyText = "";
      try {
        const s = await stream(
          {
            purpose: "chat",
            logPurpose: "compare",
            ownerId: user.id,
            useModel: modelId,
          },
          {
            instructions: prompt.instructions,
            messages: prompt.messages,
            // 추론을 켠 후보는 추론 토큰 몫만큼 상한을 늘려 답 자체의 상한을 같게 맞춘다
            maxOutputTokens:
              reasoning === "none"
                ? MAX_OUTPUT_TOKENS
                : MAX_OUTPUT_TOKENS + REASONING_OUTPUT_HEADROOM,
            reasoning,
            // 탐색 축 랜덤 정도(M1-17, `~temp=`). 없으면 채팅 기본처럼 주지 않는다
            temperature: style.temperature,
          },
          {
            onSettled: async (outcome) => {
              replyText = outcome.text;
            },
          },
        );
        await s.result.consumeStream();
        const m = await s.logged;
        const failed = m.finishReason === "error";
        return {
          label,
          model,
          content: replyText.trim().slice(0, 10000),
          error: failed ? "공급사 오류로 답을 받지 못했어요" : null,
          generation_log_id: m.logId,
          ttft_ms: m.ttftMs,
          total_ms: m.totalMs,
          input_tokens: m.inputTokens,
          output_tokens: m.outputTokens,
          cached_tokens: m.cachedTokens,
        };
      } catch (error) {
        // 설정 누락(API 키 등)은 게이트웨이가 기록하고 던진다
        console.error(`[compare] ${model} 호출 실패`, error);
        return {
          label,
          model,
          content: replyText.trim().slice(0, 10000),
          error: errorToText(error).slice(0, 500),
          generation_log_id: null,
          ttft_ms: null,
          total_ms: null,
          input_tokens: null,
          output_tokens: null,
          cached_tokens: null,
        };
      }
    }),
  );

  const { error: replyError } = await supabase
    .from("comparison_replies")
    .insert(rows.map((r) => ({ comparison_id: comparisonId, turn, ...r })));
  if (replyError) {
    console.error("[compare] 답 저장 실패", replyError);
    // 답 없는 턴이 남으면 다음 턴 대화가 어긋나므로 지우고 다시 보내게 한다
    await supabase
      .from("comparison_turns")
      .delete()
      .eq("comparison_id", comparisonId)
      .eq("turn", turn);
    return { error: "답을 저장하지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  return { error: null };
}

const scoreSchema = z.object({
  comparisonId: z.uuid(),
  turn: z.number().int().min(1).max(50),
  label: z.string().regex(/^[A-F]$/),
  key: z.enum(SCORE_FIELDS.map((f) => f.key) as [string, ...string[]]),
  value: z.number().int().min(1).max(5).nullable(),
});

/** 점수 하나 저장(같은 점수를 다시 누르면 지우기 = null). 공개한 뒤에는 RLS가 막는다 */
export async function saveCompareScore(input: z.input<typeof scoreSchema>): Promise<ActionResult> {
  await requireProfile();
  const parsed = scoreSchema.safeParse(input);
  if (!parsed.success) return { error: "잘못된 요청입니다." };
  const { comparisonId, turn, label, key, value } = parsed.data;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("comparison_replies")
    .update({ [key]: value })
    .eq("comparison_id", comparisonId)
    .eq("turn", turn)
    .eq("label", label)
    .select("turn");
  if (error) {
    console.error("[compare] 점수 저장 실패", error);
    return { error: "점수를 저장하지 못했어요." };
  }
  if (!data || data.length === 0) return { error: "결과를 공개한 뒤에는 점수를 바꿀 수 없어요." };
  return { error: null };
}

const noteSchema = z.object({
  comparisonId: z.uuid(),
  turn: z.number().int().min(1).max(50),
  label: z.string().regex(/^[A-F]$/),
  note: z.string().max(500),
});

export async function saveCompareNote(input: z.input<typeof noteSchema>): Promise<ActionResult> {
  await requireProfile();
  const parsed = noteSchema.safeParse(input);
  if (!parsed.success) return { error: "메모는 500자까지예요." };
  const { comparisonId, turn, label, note } = parsed.data;
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("comparison_replies")
    .update({ note: note.trim() || null })
    .eq("comparison_id", comparisonId)
    .eq("turn", turn)
    .eq("label", label)
    .select("turn");
  if (error || !data || data.length === 0) {
    if (error) console.error("[compare] 메모 저장 실패", error);
    return { error: "메모를 저장하지 못했어요." };
  }
  return { error: null };
}

/** 결과 공개: 이름표 뒤의 모델을 보여 준다. 공개하면 점수·턴이 잠긴다(RLS) */
export async function revealComparison(comparisonId: string): Promise<ActionResult> {
  await requireProfile();
  if (!idSchema.safeParse(comparisonId).success) return { error: "잘못된 요청입니다." };
  const supabase = await createClient();
  const { error } = await supabase
    .from("model_comparisons")
    .update({ revealed_at: new Date().toISOString() })
    .eq("id", comparisonId)
    .is("revealed_at", null);
  if (error) {
    console.error("[compare] 공개 실패", error);
    return { error: "결과를 공개하지 못했어요." };
  }
  return { error: null };
}

export async function deleteComparison(comparisonId: string): Promise<ActionResult> {
  await requireProfile();
  if (!idSchema.safeParse(comparisonId).success) return { error: "잘못된 요청입니다." };
  const supabase = await createClient();
  const { error } = await supabase.from("model_comparisons").delete().eq("id", comparisonId);
  if (error) {
    console.error("[compare] 삭제 실패", error);
    return { error: "비교를 지우지 못했어요." };
  }
  redirect("/compare");
}
