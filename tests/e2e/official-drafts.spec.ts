import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { signInAs } from "./support/session";

/**
 * M2.5 묶음 A: 기본(공식) 작품으로 바로 대화, AI 캐릭터·작품 초안.
 * 초안은 E2E 가짜 초안 모델(`src/lib/llm/fake.ts` fakeDraftModel)이 정해진 값을 돌려준다.
 */

function shown(page: Page) {
  return page.locator("main").filter({ visible: true });
}

async function signUp(page: Page, context: BrowserContext, baseURL: string, nickname: string) {
  await signInAs(context, baseURL, { id: randomUUID(), email: `${nickname}@example.com` });
  await page.goto("/onboarding");
  await shown(page).getByLabel("닉네임").fill(nickname);
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(page).toHaveURL(/\/$/);
}

test("새 사용자도 홈의 기본 작품으로 바로 대화한다 — 설정은 고칠 수 없다", async ({
  page,
  context,
  baseURL,
}) => {
  await signUp(page, context, baseURL!, "처음온사람");

  // 홈에는 두 캐릭터가 함께 나오는 작품 하나만(M3 묶음 A). 1:1 작품 둘은 숨김(기존 방은 그대로)
  const official = shown(page).getByRole("region", { name: "기본 작품" });
  await expect(official.getByRole("link")).toHaveCount(1);
  await expect(official.getByRole("link").first()).toContainText("물푸레 고서점");
  await expect(official.getByRole("link").first()).toContainText("한서윤");
  await expect(official.getByRole("link").first()).toContainText("강도현");

  await official.getByRole("link", { name: /물푸레/ }).click();
  await expect(page).toHaveURL(/\/stories\/0f1c1a10-0000-4000-8000-000000000103$/);
  const story = shown(page);
  await expect(story.getByText("기본 작품 · 누구나 대화할 수 있어요.")).toBeVisible();
  await expect(story.getByRole("link", { name: "수정" })).toHaveCount(0);
  await expect(story.getByRole("link", { name: "원작 기억" })).toHaveCount(0);

  // 수정 화면도 열리지 않는다(내 작품이 아님)
  await page.goto("/stories/0f1c1a10-0000-4000-8000-000000000103/edit");
  await expect(shown(page).getByRole("textbox", { name: "제목" })).toHaveCount(0);

  await page.goto("/stories/0f1c1a10-0000-4000-8000-000000000103");
  await shown(page).getByRole("button", { name: "대화 시작" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  const room = shown(page);
  // 인트로의 {{char2}} 줄은 도현, {{char}} 줄은 서윤의 말
  await expect(room.getByText("들었지? 들었지!", { exact: false })).toBeVisible();
  await expect(room.getByTestId("cast-bar")).toBeVisible();

  const input = room.getByRole("textbox", { name: "메시지" });
  await input.fill("무슨 소리예요?");
  await input.press("Enter");
  await expect(room.getByText('"무슨 소리예요?"라고 하셨죠?', { exact: false })).toBeVisible();

  // 이 사람의 대화는 내 채팅방에, 기본 작품 상세의 "이어서 대화하기"에도 보인다
  await page.goto("/stories/0f1c1a10-0000-4000-8000-000000000103");
  await expect(
    shown(page).getByRole("region", { name: "이어서 대화하기" }).getByRole("link"),
  ).toHaveCount(1);
});

test("AI로 캐릭터 초안 → 고쳐서 저장, 그 캐릭터로 작품 초안 → 저장", async ({
  page,
  context,
  baseURL,
}) => {
  await signUp(page, context, baseURL!, "초안작가");

  // ── 캐릭터 ──
  await page.goto("/characters/new");
  const form = shown(page);
  const draft = form.getByRole("region", { name: "AI로 초안 만들기" });
  const make = draft.getByRole("button", { name: "AI로 채우기" });
  await expect(make).toBeDisabled(); // 설명이 있어야 한다
  await draft.getByRole("textbox").fill("다정한 사장");
  await make.click();
  await expect(draft.getByText("아래 칸에 채웠어요.")).toBeVisible();
  await expect(form.getByRole("textbox", { name: "이름", exact: true })).toHaveValue(
    "리아 다정한 사장",
  );
  await expect(form.getByRole("textbox", { name: "한 줄 소개" })).toHaveValue(
    "비 오는 날에만 문을 여는 찻집 주인",
  );
  await expect(form.getByRole("textbox", { name: "3번째 줄 내용" })).toHaveValue(
    "오늘은 유자차예요. 비 오는 날엔 이게 제일이거든요.",
  );
  // 고친 뒤 저장
  await form.getByRole("textbox", { name: "이름", exact: true }).fill("리아");
  await form.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(shown(page).getByText("리아", { exact: true })).toBeVisible();

  // ── 작품: 캐릭터를 고른 뒤 설명 없이도 만들 수 있다 ──
  await page.goto("/stories/new");
  const storyForm = shown(page);
  await expect(storyForm.getByRole("checkbox", { name: /리아/ })).toBeChecked();
  const storyDraft = storyForm.getByRole("region", { name: "AI로 초안 만들기" });
  await storyDraft.getByRole("textbox").fill("소꿉친구");
  await storyDraft.getByRole("button", { name: "AI로 채우기" }).click();
  await expect(storyDraft.getByText("아래 칸에 채웠어요.")).toBeVisible();
  await expect(storyForm.getByRole("textbox", { name: "제목" })).toHaveValue(
    "빗소리 찻집 소꿉친구",
  );
  await expect(storyForm.getByRole("textbox", { name: "태그" })).toHaveValue("일상, 힐링");
  await expect(storyForm.getByRole("textbox", { name: "2번째 줄 내용" })).toHaveValue(
    "어서 오세요. 비를 많이 맞으셨네요.",
  );
  await storyForm.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/stories\/[0-9a-f-]{36}$/);
  await expect(shown(page).getByRole("heading", { name: "빗소리 찻집 소꿉친구" })).toBeVisible();
});
