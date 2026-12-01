import { connection, type NextRequest } from "next/server";

import { getProfile, getSessionUser } from "@/lib/auth/dal";
import {
  assertProviderKey,
  getModelId,
  LlmConfigError,
  MODEL_PURPOSES,
  type ModelPurpose,
} from "@/lib/llm/config";
import { generate } from "@/lib/llm/gateway";
import { estimateCostUsd } from "@/lib/llm/prices";

/**
 * M0-5 검수용: LLM을 한 번 짧게 불러 보고 `generation_logs`에 남은 행 id를 돌려준다.
 * - 로그인 + 프로필이 있는 사용자만 (proxy가 비로그인 `/api/*`를 401로 막지만, 여기서도 다시 확인한다)
 * - `?purpose=chat|extract|summarize`로 어느 모델 설정을 시험할지 고른다 (기본 chat)
 * - 응답에 키나 공급사 오류 원문을 담지 않는다. 원문은 generation_logs.error와 서버 로그에서 본다.
 */
const NO_STORE = { "Cache-Control": "no-store" };

export async function GET(request: NextRequest) {
  await connection();

  const user = await getSessionUser();
  const profile = user ? await getProfile(user.id) : null;
  if (!user || !profile) {
    return Response.json({ ok: false, error: "unauthorized" }, { status: 401, headers: NO_STORE });
  }

  const param = request.nextUrl.searchParams.get("purpose") ?? "chat";
  if (!(MODEL_PURPOSES as readonly string[]).includes(param)) {
    return Response.json(
      { ok: false, error: `purpose는 ${MODEL_PURPOSES.join(", ")} 중 하나` },
      { status: 400, headers: NO_STORE },
    );
  }
  const purpose = param as ModelPurpose;

  try {
    assertProviderKey(getModelId(purpose));
  } catch (error) {
    // 설정 문제는 사용자가 고칠 수 있게 메시지를 그대로 보여 준다 (변수 이름만 담기고 값은 없다)
    if (error instanceof LlmConfigError) {
      return Response.json({ ok: false, error: error.message }, { status: 500, headers: NO_STORE });
    }
    throw error;
  }

  try {
    const { text, metrics } = await generate(
      { purpose, logPurpose: "test", ownerId: user.id },
      {
        instructions: "한국어로 한 문장만 답한다.",
        prompt: "연결 확인입니다. 짧게 인사해 주세요.",
        maxOutputTokens: 64,
      },
    );
    return Response.json(
      {
        ok: true,
        purpose,
        text,
        ...metrics,
        estimatedCostUsd: estimateCostUsd(metrics.modelId, metrics),
      },
      { headers: NO_STORE },
    );
  } catch (error) {
    console.error("[llm/ping] 호출 실패", error);
    return Response.json(
      { ok: false, error: "LLM 호출 실패. generation_logs의 error 칸을 확인하세요." },
      { status: 502, headers: NO_STORE },
    );
  }
}
