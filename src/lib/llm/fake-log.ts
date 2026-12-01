import type { LogWriter } from "./log";

/**
 * E2E 전용 로그 저장 함수(M1-10). 가짜 모델(`fake:e2e`)로 부른 호출만 이리로 온다(`gateway.ts`의 writerFor).
 * E2E에는 Postgres(DATABASE_URL)가 없어 generation_logs를 쓸 수 없으므로,
 * 가짜 Supabase(`tests/e2e/support/fake-supabase.mjs`)의 E2E 전용 경로에 보내 프롬프트 검사기가 읽게 한다.
 * 운영에서는 E2E_FAKE_LLM을 넣지 않으므로 이 함수가 불릴 일이 없다.
 */
export const fakeLogWriter: LogWriter = async (entry) => {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL;
  if (!base) return null;
  const res = await fetch(`${base}/__e2e/generation_logs`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(entry),
  });
  if (!res.ok) throw new Error(`가짜 로그 저장 실패: ${res.status}`);
  const { id } = (await res.json()) as { id?: string };
  return id ?? null;
};
