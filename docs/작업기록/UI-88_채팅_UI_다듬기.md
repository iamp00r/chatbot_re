# 채팅 UI 다듬기 — 다크 모드·고정 머리·책갈피·방 안 페르소나

| PR | 이슈 | 완료일 | 주요 파일 |
|---|---|---|---|
| (PR 번호) | #88 | (검수 뒤) | `src/lib/ui/theme.ts`, `src/hooks/use-theme.ts`, `src/components/theme-toggle.tsx`, `src/components/chat/chat-scroll-nav.tsx`, `src/hooks/use-room-bookmarks.ts`, `src/components/chat/room-persona.tsx`, `src/app/rooms/[id]/page.tsx` |

## 개요

사용자 요청 네 가지(백로그 밖):

1. **다크 모드 전환** — 라이트·다크·기기 설정 중 고른다. 홈 인사 줄과 채팅 머리의 해/달 버튼.
2. **채팅 머리 고정** — "← 내 채팅방 · 작품 · 방 이름 · ⋮ · 나/모델" 블록이 스크롤해도 화면 위에 붙어 있다.
3. **맨 위로·맨 아래로·책갈피** — 입력칸 위 오른쪽에 떠 있는 둥근 버튼들.
4. **채팅방 안 페르소나** — 머리의 "나: 하윤 ⌄"를 누르면 이 방의 페르소나를 고르고, 고치고, 새로 만든다(M1-5에서 미뤄 둔 것).

DB는 바꾸지 않았다.

| 다크 + 고정 머리 | 책갈피 목록 | 방 안 페르소나 |
|---|---|---|
| ![](images/UI-88_sticky_dark.png) | ![](images/UI-88_bookmarks.png) | ![](images/UI-88_persona_dark.png) |

## 구현 내용

### 1) 다크 모드 — "첫 그리기 전에 클래스 붙이기"

shadcn 테마는 이미 `globals.css`에 `.dark { --background: … }` 색이 있고 `@custom-variant dark (&:is(.dark *))`로 `dark:` 클래스도 쓸 수 있었다. 남은 일은 **`<html>`에 `dark` 클래스를 언제, 어떻게 붙이느냐**다.

문제: 고른 값은 브라우저(localStorage)에만 있다. 서버는 모르니 서버 HTML은 늘 밝은 화면이고, React가 붙은 뒤(useEffect)에 클래스를 붙이면 **밝은 화면이 잠깐 번쩍인다**(FOUC).

해결: `<head>`에 작은 스크립트를 직접 넣어 **HTML을 읽는 순간, 그리기 전에** 클래스를 정한다.

```tsx
// src/app/layout.tsx
<html lang="ko" className="h-full antialiased" suppressHydrationWarning>
  <head>
    <script dangerouslySetInnerHTML={{ __html: THEME_INIT_SCRIPT }} />
  </head>
```

```ts
// src/lib/ui/theme.ts — 저장 키를 상수에서 받아 문자열로 만든다(테스트가 같은 키인지 본다)
var t = localStorage.getItem("loom:theme");
var d = t === "dark" || (t !== "light" && matchMedia("(prefers-color-scheme: dark)").matches);
document.documentElement.classList.toggle("dark", d)
```

- `suppressHydrationWarning`: 스크립트가 서버 HTML과 다르게 `<html class>`를 바꾸므로, 그 요소 하나의 불일치 경고만 끈다(자식에는 적용되지 않는다).
- 버튼(`ThemeToggle`)은 `useTheme` 훅을 쓴다. `useSyncExternalStore(subscribe, read, () => "system")` — 서버와 hydrate 첫 그리기는 "system"(서버 값), 그 뒤 실제 저장 값으로 다시 그린다. 그래서 hydration 불일치가 없다. 여러 버튼이 같은 값을 보게 바꿀 때 `loom:theme-change` 이벤트를 보낸다(상태창 보이기 `use-reply-state-visible`과 같은 방식).
- "기기 설정"이면 `matchMedia(...).addEventListener("change")`로 휴대폰이 밤에 어두워지는 것도 따라간다.
- `.dark { color-scheme: dark }`: 스크롤바·체크박스 같은 브라우저 기본 모양도 어둡게.
- 기존 화면 색은 대부분 `bg-background`·`text-muted-foreground` 같은 테마 변수라 따로 고칠 곳이 거의 없었다(기억 화면의 색 표시는 이미 `dark:` 짝이 있었다).

### 2) 채팅 머리 고정 — `position: sticky`

```tsx
<header id="room-header"
  className="sticky top-0 z-20 -mx-6 border-b bg-background/95 px-6 pt-6 pb-3 backdrop-blur ...">
```

- `fixed`가 아니라 `sticky`: 문서 흐름에 자리를 차지한 채 있다가, 스크롤로 위에 닿으면 붙는다. 그래서 아래 내용이 머리 밑으로 숨어 시작하지 않고, 높이를 따로 계산해 여백을 줄 필요도 없다.
- 배경을 칠해야(반투명 + 흐림) 아래 메시지가 비쳐 겹쳐 보이지 않는다. `-mx-6 px-6`은 `main`의 좌우 여백까지 배경을 넓히는 것.
- `main`의 위 여백(`py-8`)은 `pb-8`로 바꾸고 머리에 `pt-6`을 줬다. 위 여백이 `main`에 있으면 머리가 붙은 뒤에도 그만큼 비어 보인다.
- 입력칸(`form`)은 원래 `sticky bottom-0`이었다 → 위아래가 모두 붙어 있는 구조.

### 3) 맨 위로·맨 아래로·책갈피 (`chat-scroll-nav.tsx`)

**위치**: 입력칸 `form` 안에 `absolute right-0 bottom-full`로 둔다. `sticky`도 위치 기준(containing block)이 되므로, 입력칸이 여러 줄로 커져도 버튼이 늘 그 바로 위에 붙는다.

**숨기기**: `scroll`·`resize`와 `ResizeObserver(document.body)`(답이 흘러나와 문서가 길어질 때)로 끝에서 120px 안인지 잰다. 맨 위에서는 "맨 위로"를, 맨 아래에서는 "맨 아래로"를 숨긴다. 잦은 이벤트라 `requestAnimationFrame`으로 한 프레임에 한 번만 잰다.

**책갈피 저장** — 메시지 **seq**를 브라우저에 방마다(`loom:bookmarks:<방 id>`).

| 선택지 | 장점 | 단점 | 결정 |
|---|---|---|---|
| DB 테이블 | 기기 사이 공유 | 마이그레이션·RLS·운영 적용 | ✗ (필요해지면 옮김) |
| localStorage, 메시지 id | 쉬움 | 다시 생성으로 다른 답을 고르면 id가 바뀌어 책갈피가 사라짐 | ✗ |
| **localStorage, seq** | 다른 답을 골라도 그 자리 유지 | 되감기로 seq가 사라지면 다음 메시지가 같은 seq를 쓸 수 있음 | ✓ |

- 되감기로 없어진 seq는 목록에 보이지 않게 거른다(`messages.find`). 같은 seq에 새 메시지가 오면 그 자리에 책갈피가 남는데, "그 지점"이라는 뜻으로는 맞아서 그대로 둔다.
- 다는 곳: 메시지 ⋮ 메뉴의 "책갈피"(마지막 메시지는 도구 줄 버튼), 또는 책갈피 버튼 메뉴의 **"지금 보는 곳에 책갈피"** — 머리 바로 아래에 보이는 첫 `[data-seq]` 메시지.
- 옮겨 가기: `scrollIntoView`를 쓰면 메시지가 **고정 머리 밑에 가려진다**. 그래서 머리의 아래 끝을 재서 직접 계산한다.

```ts
const top = el.getBoundingClientRect().top + window.scrollY - headerBottom() - 12;
window.scrollTo({ top, behavior: "smooth" });
el.animate([{ opacity: 0.35 }, { opacity: 1 }], { duration: 700, delay: 300, iterations: 2 }); // 어디인지 깜빡
```

- `useSyncExternalStore`는 getSnapshot이 **같은 값이면 같은 참조**를 돌려줘야 한다(아니면 무한 다시 그리기). 그래서 저장 문자열(raw)이 같으면 이전 배열을 돌려주게 캐시했다.
- 방마다 50개까지. 저장 값이 깨져도(`parseBookmarks`) 빈 목록으로 읽는다.

### 4) 채팅방 안 페르소나 (`room-persona.tsx`, `setRoomPersona`)

**DB를 안 바꿔도 되는 이유** — M0-2·M1-3에서 이미:
- `rooms_update` 정책: 방 주인은 자기 방 행을 고칠 수 있다.
- `rooms_persona` 트리거: `persona_id`를 바꿀 때 **방 주인의 페르소나인지** 검사한다(아니면 42501).

그래서 서버 액션은 `rooms.update({ persona_id })`만 한다(사용자 JWT, `owner_id` 조건). `null`이면 닉네임으로 대화.

**화면**: "나: 하윤 ⌄"를 누르면 대화 상자 —
- 목록: 내 페르소나(사진·기본 표시·설명 두 줄) + "고르기"/"지금", "페르소나 없이(닉네임)", "새 페르소나 만들기".
- 연필 → 같은 대화 상자 안에서 **페르소나 화면의 폼(`PersonaForm`)을 그대로** 쓴다.

`PersonaForm`을 대화 상자에서 쓰려고 바꾼 점:
- `onSaved` prop: 넘기면 폼이 `stay=1`을 보내고, `savePersona`는 `/personas`로 redirect하는 대신 `{ savedId }`를 돌려준다. 폼은 결과가 오면 `onSaved(id)`를 부른다.
- 새로 만들면 바로 이 방의 페르소나로 고르고 닫는다. 고치면 목록으로 돌아간다.

**겪은 문제 — 저장해도 대화 상자가 안 돌아옴**

처음에는 수정 폼의 key를 페르소나 화면처럼 `${id}-${updatedAt}`로 줬다. 저장하면 서버 액션 응답과 함께 **방 화면이 다시 그려지고**(revalidatePath), 새 `updatedAt` 때문에 key가 바뀌어 **폼이 새로 만들어진다.** 새 폼의 `useActionState`는 처음 상태라 `savedId`를 못 보고, `onSaved`가 불리지 않았다. → 대화 상자 안에서는 key를 **id로만** 준다(E2E가 잡음).

**반영 범위**: 바꾸면 **다음 답부터** 프롬프트 5번(사용자 페르소나)이 바뀐다. 이미 오간 내 메시지 옆 이름·사진은 화면에서 지금 페르소나로 보인다(메시지에 페르소나를 따로 저장하지 않기 때문 — 기존 구조 그대로).

## 테스트

- 단위 `tests/unit/ui-bookmarks-theme.test.ts`: 책갈피 읽기(정수·중복·정렬·깨진 값)·넣고 빼기·50개 한도·한 줄 자르기(이모지 안전), 테마 값·기기 설정 판단·첫 화면 스크립트가 같은 키를 읽는지.
- E2E `tests/e2e/chat-ui.spec.ts`(가짜 Supabase에 `rooms` PATCH `persona_id` + 내 페르소나 검사 흉내 추가):
  1. 다크 모드: 고르면 바로, 새로고침·홈에서도 유지, 기기 설정이면 기기 색을 따라감
  2. 긴 대화: 머리가 화면 맨 위(y=0)에 붙어 있음, 맨 아래로/맨 위로, 책갈피 → 새로고침 → 목록에서 눌러 머리 바로 아래로, 지금 보는 곳 책갈피, 빼기
  3. 페르소나: 새로 만들면 바로 이 방에, 다음 말부터 새 이름, 다른 페르소나 수정, 바꾸기, 페르소나 없이(닉네임), 새로고침 유지

## 명세와 달라진 점

- 명세 M1-5 메모는 "채팅방 안에서 페르소나 바꾸기는 채팅 화면 설정 탭을 만들 때"였다. 설정 탭 없이 머리의 "나: …"를 누르는 대화 상자로 했다.

## 개념 정리

- **FOUC / 깜빡임 없는 테마**: 서버가 모르는 값(localStorage)으로 첫 화면을 바꿔야 하면, React보다 먼저 도는 `<head>` 인라인 스크립트가 거의 유일한 방법이다. 쿠키에 저장하면 서버도 알 수 있지만 요청마다 쿠키를 읽어 페이지 캐시가 어려워진다.
- **sticky vs fixed**: sticky는 자기 자리를 지키다 경계에 닿으면 붙는다(부모 안에서만). fixed는 흐름에서 빠져 화면에 고정되므로 아래 내용에 여백을 따로 줘야 한다.
- **useSyncExternalStore**: React 밖의 값(localStorage, matchMedia)을 안전하게 읽는 훅. 서버 스냅샷을 따로 줘서 hydration 불일치를 피한다.
- **React key와 상태**: key가 바뀌면 컴포넌트는 "다른 것"이 되어 상태(useState·useActionState)가 처음으로 돌아간다. 서버 데이터로 key를 만들 땐, 그 데이터가 언제 바뀌는지(이번처럼 저장 직후)를 따져야 한다.

## 검수 중 질문과 답

(검수 뒤 채움)
