---
paths:
  - "src/lib/auth/**"
  - "src/lib/supabase/**"
  - "src/proxy.ts"
  - "src/app/**/page.tsx"
  - "src/app/**/actions.ts"
  - "src/app/**/route.ts"
---

# 인증 규칙 (M0-3에서 정함, 상세: docs/작업기록/M0-3_로그인.md)

- 3중 방어: `src/proxy.ts`는 낙관적 검사(비로그인 화면 → `/login?next=`, `/api/*` → 401) → 실제 확인은 `src/lib/auth/dal.ts` → 최종은 RLS.
- 새 화면·서버 액션은 반드시 `requireProfile()`(온보딩 화면만 `requireUser()`)을 부른다. 이 둘은 redirect 하므로 **API 라우트에서는** `getSessionUser()` + `getProfile()`로 확인하고 401을 돌려준다(예: `src/app/api/llm/ping/route.ts`).
- Supabase 서버 클라이언트는 `@/lib/supabase/server`의 `createClient()`(anon 키 + 사용자 JWT, RLS 적용). 서비스 롤 키는 쓰지 않는다. RLS를 우회해야 하는 서버 쓰기(`generation_logs` 등)는 Drizzle `getDb()`로 하고 소유권을 코드에서 확인한다.
- 세션을 읽는 컴포넌트는 `<Suspense>` 안에 둔다(Cache Components). 요청마다 실행할 라우트는 `await connection()`.
- 돌아갈 주소는 `safeNextPath`로 검사한다(열린 리다이렉트 방지).
- 매직링크는 요청한 브라우저에서 열어야 한다(PKCE).
- `NEXT_PUBLIC_SUPABASE_URL`은 `https://<ref>.supabase.co`(경로 없음). `src/lib/supabase/env.ts`가 경로를 잘라 내지만 값도 경로 없이 두게 안내한다.
- 인증·RLS를 건드린 PR은 올리기 전에 `security-review`를 돌린다.
