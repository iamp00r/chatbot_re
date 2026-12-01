---
name: review-guide
description: 사용자에게 PR 검수(미리보기 배포 확인), 환경 변수 추가·변경, Vercel Redeploy, Supabase 설정 확인을 안내할 때 쓰는 절차와 정확한 주소·화면 위치. PR의 "확인 방법"을 쓸 때나 사용자가 배포·설정 문제를 겪을 때 쓴다.
---

# 검수·배포 안내

사용자는 인프라에 익숙하지 않다. **화면 순서대로**, 누를 버튼 이름을 굵게 적는다. 키·비밀값은 채팅에 붙여 넣게 하지 않는다. 전체 절차 문서: `docs/05_배포.md`.

## 주소
| 용도 | 주소 |
|---|---|
| 운영 | https://chatbot-re.vercel.app |
| PR 미리보기 | `https://chatbot-re-git-<브랜치의 / 를 - 로>-travel-yaho.vercel.app` (예: 브랜치 `10/feat-ai-llm-gateway` → `chatbot-re-git-10-feat-ai-llm-gateway-travel-yaho.vercel.app`) |
| 상태 확인 | `<주소>/api/health` → `{"ok":true,"db":"up"}` (로그인 불필요) |
| LLM 확인 | `<주소>/api/llm/ping?purpose=chat` (로그인 필요) |

- 미리보기는 Vercel에 로그인한 사람만 열린다(Deployment Protection). 앱 로그인도 따로 필요하다.
- 미리보기와 운영은 **같은 Supabase DB**를 쓴다. 미리보기에서 만든 데이터는 실제 데이터다.
- Vercel 프로젝트 `chatbot-re`, 계정 슬러그 `travel-yaho`. `main` 머지 → 운영 자동 배포, PR 푸시 → 미리보기 자동 배포.

## 환경 변수를 추가·변경할 때
1. 로컬: `.env.local`에 넣는다(`.env.example`에 자리가 있어야 한다).
2. Vercel → `chatbot-re` → **Settings → Environment Variables** → **Add**. 환경 **Production · Preview · Development 모두 체크**(M0-5 검수 때 Production만 체크돼 미리보기에서 값이 비어 있었다).
3. 따옴표·앞뒤 공백 없이 넣는다.
4. **다시 배포해야 반영된다.** Vercel은 배포를 만들 때 환경 변수를 고정한다.
   - 미리보기: **Deployments** 목록에서 **브랜치가 그 PR 브랜치이고 환경이 Preview인 줄** → **⋯ → Redeploy**. 목록 맨 위는 보통 운영 배포라 그것을 다시 배포해도 미리보기에는 반영되지 않는다. 새 커밋을 푸시해도 새 미리보기가 만들어진다.
   - 운영: 환경이 Production인 최신 줄 → **⋯ → Redeploy** (또는 머지하면 자동).
   - 상태가 **Ready**가 된 뒤 연다.
- `NEXT_PUBLIC_*`는 빌드 때 코드에 박히므로 바꾸면 반드시 다시 빌드해야 한다.

## 현재 Vercel 환경 변수 (2026-12-01)
Supabase 4개(`NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`, `DATABASE_URL`) + LLM 4개(`GOOGLE_GENERATIVE_AI_API_KEY`, `LLM_CHAT_MODEL`, `LLM_EXTRACT_MODEL`, `LLM_SUMMARY_MODEL`, Production·Preview) + M1-13 키 2개(`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`). `LLM_CHAT_MODEL`은 M1-13 결정으로 `google:gemini-3.5-flash`(사용자가 바꿈). `LLM_COMPARE_MODELS`는 넣지 않음(코드 기본 5종). 새 변수를 추가하면 이 목록을 고친다.

## Supabase 설정
- Auth URL: Site URL `https://chatbot-re.vercel.app`, Redirect URLs `http://localhost:3000/**`, `https://chatbot-re.vercel.app/**`, `https://chatbot-re-*-travel-yaho.vercel.app/**`.
- Google 제공자 켬(Client ID·Secret 입력 완료). main 보호: Squash만, PR·CI 통과 필수, 머지 브랜치 자동 삭제.
- 설정 변경(제공자·URL·메일 양식)은 "완료" 메모만 믿지 말고 **검수 전에 사용자에게 화면에서 상태를 확인받는다**(M0-3 교훈: Google 제공자가 꺼져 있었음).
- DB 깨우기: `.github/workflows/keepalive.yml`이 저장소 변수 `PRODUCTION_URL`로 월·목 `/api/health` 호출. 실패하면 Actions에서 확인.

## Claude가 할 수 없는 것
- 클라우드 세션이라 사용자 컴퓨터의 `.env.local`, Supabase·Vercel·AI Studio 화면을 볼 수 없다. 실제 연결 확인은 사용자가 한다(미리보기 링크로).
- Supabase·Vercel 커넥터가 claude.ai 설정에 연결돼 있으면 그걸로 직접 확인·적용할 수 있다(연결 권장).

## 오류가 났을 때 보는 곳
| 증상 | 볼 곳 |
|---|---|
| 화면 500, API 오류 | Vercel → 해당 배포 → **Logs** |
| `/api/llm/ping` 502 | Supabase → Table Editor → `generation_logs` 최신 행의 `error` 칸 |
| `…이(가) 비어 있습니다` | 환경 변수 누락 또는 Preview 체크 누락 또는 Redeploy 안 함 |
| `db: down` | `DATABASE_URL` 값, Supabase 일시정지 여부 |
| 로그인 401 | `NEXT_PUBLIC_SUPABASE_URL`에 경로가 붙었는지, Supabase Redirect URLs |
