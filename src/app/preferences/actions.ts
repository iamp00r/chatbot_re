"use server";

import { revalidatePath } from "next/cache";

import { requireProfile } from "@/lib/auth/dal";
import { createClient } from "@/lib/supabase/server";

const PATH = "/preferences";

/**
 * "내 취향"(M1-16) 켜기/끄기. 끄면 다음 답부터 선호를 반영하지 않는다(기본 800자·평서체 지문).
 * 기록은 계속 남는다 — 다시 켜면 그동안의 반응까지 반영된다. 사용자 JWT로 써서 RLS(본인 행만)가 지킨다.
 */
export async function setLearnPreferences(enabled: boolean): Promise<{ error: string | null }> {
  const { user } = await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase
    .from("profiles")
    .update({ learn_preferences: enabled === true })
    .eq("id", user.id);
  if (error) {
    console.error("[preferences] 켜기/끄기 실패", error);
    return { error: "저장하지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  revalidatePath(PATH);
  return { error: null };
}

/** 내 반응 기록을 모두 지운다(되돌릴 수 없음). 선호는 기본값으로 돌아간다 */
export async function clearFeedback(): Promise<{ error: string | null }> {
  const { user } = await requireProfile();
  const supabase = await createClient();
  const { error } = await supabase.from("feedback_events").delete().eq("owner_id", user.id);
  if (error) {
    console.error("[preferences] 기록 지우기 실패", error);
    return { error: "지우지 못했어요. 잠시 뒤 다시 시도하세요." };
  }
  revalidatePath(PATH);
  return { error: null };
}
