import { z } from "zod";

import { getSessionUser } from "@/lib/auth/dal";
import { selectVariant, TurnRuleError } from "@/lib/chat/turn";
import { createClient } from "@/lib/supabase/server";

/**
 * 스와이프: 마지막 캐릭터 답에서 고른 변형을 저장한다 (M1-7, 명세서 §9 `POST /rooms/:id/messages/:seq/select`).
 * body `{ variant }`. 규칙(마지막 seq만, 있는 변형만, 내 방만)은 DB 함수 select_variant가 지킨다.
 * 성공하면 204. 오류는 `{ error: { code, message } }`.
 */

// 번호는 지운 후보 다음으로 계속 늘어난다(M1-8: 지우고 다시 생성). 개수 한도(10개)는 DB가 지킨다
const bodySchema = z.object({ variant: z.number().int().min(0).max(2_147_483_647) });

function fail(status: number, code: string, message: string) {
  return Response.json(
    { error: { code, message } },
    { status, headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(
  request: Request,
  ctx: RouteContext<"/api/rooms/[id]/messages/[seq]/select">,
) {
  const user = await getSessionUser();
  if (!user) return fail(401, "unauthorized", "로그인이 필요해요.");

  const { id, seq: rawSeq } = await ctx.params;
  const seq = Number(rawSeq);
  if (!z.uuid().safeParse(id).success || !Number.isSafeInteger(seq) || seq < 1) {
    return fail(404, "not_found", "답을 찾을 수 없어요.");
  }

  const parsed = bodySchema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return fail(400, "bad_request", "잘못된 요청이에요.");

  const supabase = await createClient();
  try {
    await selectVariant(supabase, id, seq, parsed.data.variant);
  } catch (error) {
    if (error instanceof TurnRuleError) {
      return fail(error.code === "not_found" ? 404 : 409, error.code, error.message);
    }
    console.error("[select] 실패", error);
    return fail(500, "save_failed", "고르지 못했어요. 잠시 뒤 다시 시도하세요.");
  }
  return new Response(null, { status: 204, headers: { "Cache-Control": "no-store" } });
}
