import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { FAKE_SUPABASE_URL, signInAs } from "./support/session";

// 1×1 PNG(브라우저가 실제로 디코딩·리사이즈할 수 있는 이미지)
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

async function signUp(page: Page, context: BrowserContext, baseURL: string, nickname: string) {
  const id = randomUUID();
  await signInAs(context, baseURL, { id, email: `${nickname}@example.com` });
  await page.goto("/onboarding");
  await page.getByLabel("닉네임").fill(nickname);
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(page).toHaveURL(/\/$/);
  return id;
}

test("캐릭터 만들기 → 목록 → 수정 → 지우기", async ({ page, context, baseURL }) => {
  const userId = await signUp(page, context, baseURL!, "제작자");

  await page.getByRole("link", { name: "내 캐릭터" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(page.getByText("아직 만든 캐릭터가 없어요.")).toBeVisible();

  await page.getByRole("link", { name: "새 캐릭터" }).click();
  await expect(page.getByRole("heading", { name: "새 캐릭터" })).toBeVisible();

  // 말투는 필수
  await page.getByLabel("이름").fill("리아");
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page.getByText("말투를 입력하세요.")).toBeVisible();

  // 칸별 글자 수 표시, 예시 대화 2,000자 초과면 저장할 수 없다
  const example = page.getByLabel("예시 대화");
  await example.fill("가".repeat(2001));
  await expect(page.getByText("2,001 / 2,000자 (1자 초과)")).toBeVisible();
  await expect(page.getByRole("button", { name: "만들기" })).toBeDisabled();
  await expect(page.getByText("글자 수 한도를 넘은 칸이 있어 저장할 수 없어요.")).toBeVisible();
  await example.fill("가".repeat(2000));
  await expect(page.getByText("2,000 / 2,000자")).toBeVisible();
  await expect(page.getByRole("button", { name: "만들기" })).toBeEnabled();

  await page.getByLabel("말투").fill('해요체. 문장 끝을 흐린다.\n"오늘도 오셨네요…?"');
  await expect(page.getByText("말투를 입력하세요.")).toBeHidden();
  await page.getByLabel("한 줄 소개").fill("비 오는 날의 찻집 주인");

  // 아바타: 브라우저에서 줄여 미리보기
  await page.locator("#avatar").setInputFiles({
    name: "a.png",
    mimeType: "image/png",
    buffer: PNG_1PX,
  });
  await expect(page.getByAltText("아바타 미리보기")).toHaveAttribute("src", /^blob:/);

  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  const item = page.getByRole("link", { name: /리아/ });
  await expect(item).toBeVisible();
  await expect(page.getByText("비 오는 날의 찻집 주인")).toBeVisible();
  await expect(item.locator("img")).toHaveAttribute(
    "src",
    new RegExp(`^${FAKE_SUPABASE_URL}/storage/v1/object/public/avatars/${userId}/`),
  );

  // 수정: 저장된 값이 채워져 있다
  await item.click();
  await expect(page).toHaveURL(/\/characters\/[0-9a-f-]+\/edit$/);
  await expect(page.getByLabel("이름")).toHaveValue("리아");
  await expect(page.getByLabel("예시 대화")).toHaveValue("가".repeat(2000));
  await page.getByLabel("한 줄 소개").fill("비 오는 날에만 문을 여는 찻집 주인");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(page.getByText("비 오는 날에만 문을 여는 찻집 주인")).toBeVisible();

  // 지우기: 확인 창 → 목록이 비고 아바타 파일도 지워진다
  await page.getByRole("link", { name: /리아/ }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "지우기", exact: true }).last().click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(page.getByText("아직 만든 캐릭터가 없어요.")).toBeVisible();
  const avatars: string[] = await (await fetch(`${FAKE_SUPABASE_URL}/__test/avatars`)).json();
  expect(avatars.filter((p) => p.startsWith(userId))).toEqual([]);
});

test("남의 캐릭터는 수정 화면이 열리지 않고 목록에도 없다", async ({ browser, baseURL }) => {
  const a = await browser.newContext();
  const pageA = await a.newPage();
  await signUp(pageA, a, baseURL!, "에이");
  await pageA.goto("/characters/new");
  await pageA.getByLabel("이름").fill("비밀 캐릭터");
  await pageA.getByLabel("말투").fill("반말.");
  await pageA.getByRole("button", { name: "만들기" }).click();
  await pageA.getByRole("link", { name: /비밀 캐릭터/ }).click();
  await expect(pageA).toHaveURL(/\/edit$/);
  const editUrl = pageA.url();

  const b = await browser.newContext();
  const pageB = await b.newPage();
  await signUp(pageB, b, baseURL!, "비");
  // 화면 틀을 먼저 스트리밍한 뒤 notFound()가 나므로 상태 코드는 200이다. 화면으로 확인한다.
  await pageB.goto(editUrl);
  await expect(pageB.getByRole("heading", { name: "캐릭터를 찾을 수 없어요" })).toBeVisible();
  await expect(pageB.getByLabel("이름")).toHaveCount(0);
  await pageB.goto("/characters");
  await expect(pageB.getByText("아직 만든 캐릭터가 없어요.")).toBeVisible();

  await a.close();
  await b.close();
});
