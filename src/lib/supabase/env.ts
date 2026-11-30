/**
 * Supabase 공개 설정(주소·anon 키). 브라우저에도 노출되는 값이다.
 * NEXT_PUBLIC_* 는 빌드 때 코드에 박히므로 반드시 `process.env.이름` 형태로 직접 읽는다.
 * 값이 없으면 null — CI처럼 Supabase 없이 빌드·테스트하는 환경에서도 앱이 뜨게 한다(이때는 전부 "로그인 안 됨").
 */
export function getSupabaseEnv(): { url: string; anonKey: string } | null {
  const url = normalizeSupabaseUrl(process.env.NEXT_PUBLIC_SUPABASE_URL);
  const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY?.trim();
  if (!url || !anonKey) return null;
  return { url, anonKey };
}

/**
 * Supabase 주소는 `https://<ref>.supabase.co`(경로 없음)여야 한다. 클라이언트가 뒤에 `/auth/v1`, `/rest/v1`을 붙인다.
 * 대시보드의 "RESTful endpoint"(`…/rest/v1`)나 끝 슬래시를 넣어도 동작하도록 origin만 남긴다.
 * (실제로 `/rest/v1`이 붙은 값 때문에 Google 로그인이 `…/rest/v1/auth/v1/authorize` 401로 실패했다.)
 */
export function normalizeSupabaseUrl(value: string | undefined): string | null {
  if (!value?.trim()) return null;
  try {
    const url = new URL(value.trim());
    if (url.protocol !== "https:" && url.protocol !== "http:") return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function requireSupabaseEnv(): { url: string; anonKey: string } {
  const env = getSupabaseEnv();
  if (!env) {
    throw new Error(
      "NEXT_PUBLIC_SUPABASE_URL / NEXT_PUBLIC_SUPABASE_ANON_KEY가 없습니다. .env.local을 확인하세요 (.env.example 참고).",
    );
  }
  return env;
}
