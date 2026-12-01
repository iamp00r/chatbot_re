import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { shown } from "./support/chat";
import { signInAs } from "./support/session";

/**
 * M1-11 채팅방 목록·이름 바꾸기·삭제. LLM은 가짜 모델(E2E_FAKE_LLM=1).
 */

async function setUp(page: Page, context: BrowserContext, baseURL: string) {
  await signInAs(context, baseURL, { id: randomUUID(), email: "rooms@example.com" });
  await page.goto("/onboarding");
  await shown(page).getByLabel("닉네임").fill("손님");
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.goto("/characters/new");
  await page.getByRole("textbox", { name: "이름", exact: true }).fill("리아");
  await page.getByRole("textbox", { name: "1번째 줄 내용" }).fill("메뉴 좀 보여 주세요.");
  await page.getByRole("textbox", { name: "2번째 줄 내용" }).fill("오늘은 유자차가 좋아요.");
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/characters$/);

  await page.goto("/stories/new");
  const form = shown(page);
  await form.getByRole("textbox", { name: "제목" }).fill("비 오는 찻집");
  await form.getByRole("textbox", { name: "1번째 줄 내용" }).fill("문에 달린 종이 울린다.");
  await form.getByRole("textbox", { name: "2번째 줄 내용" }).fill("어서 오세요.");
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/stories\/[0-9a-f-]{36}$/);
  return page.url();
}

async function startRoom(page: Page, storyUrl: string) {
  await page.goto(storyUrl);
  await shown(page).getByRole("button", { name: "대화 시작" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  return page.url();
}

async function send(page: Page, text: string) {
  const input = shown(page).getByRole("textbox", { name: "메시지" });
  await input.fill(text);
  await input.press("Enter");
  // 답이 다 오면 다시 "보내기" 버튼이 보인다
  await expect(shown(page).getByRole("button", { name: "보내기" })).toBeVisible();
  await expect(shown(page).getByText(`"${text}"라고 하셨죠?`)).toBeVisible();
}

function rows(page: Page) {
  return shown(page).getByRole("list", { name: "채팅방 목록" }).locator(":scope > li");
}

async function rename(page: Page, menuName: string, title: string) {
  await shown(page).getByRole("button", { name: menuName }).first().click();
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).click();
  const dialog = page.getByRole("dialog", { name: "이름 바꾸기" });
  await dialog.getByLabel("채팅방 이름").fill(title);
  await dialog.getByRole("button", { name: "저장" }).click();
  await expect(dialog).toBeHidden();
}

test("목록은 최근 대화 순, 이름 바꾸기는 순서를 바꾸지 않고, 지우면 사라진다", async ({
  page,
  context,
  baseURL,
}) => {
  const storyUrl = await setUp(page, context, baseURL!);

  // 아직 방이 없으면 안내
  await page.goto("/rooms");
  await expect(shown(page).getByText(/아직 채팅방이 없어요/)).toBeVisible();

  // 방 A: 말을 한 번 하고 이름을 바꾼다
  const roomA = await startRoom(page, storyUrl);
  await send(page, "유자차 주세요.");
  await rename(page, "비 오는 찻집 채팅방 메뉴", "첫 번째 방");
  await expect(shown(page).getByRole("heading", { name: "첫 번째 방" })).toBeVisible();

  // 방 B: 나중에 만들었으니 맨 위
  await startRoom(page, storyUrl);
  await page.goto("/rooms");
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).nth(0)).toContainText("비 오는 찻집");
  await expect(rows(page).nth(0)).toContainText("리아: 어서 오세요.");
  await expect(rows(page).nth(1)).toContainText("첫 번째 방");
  await expect(rows(page).nth(1)).toContainText('리아: 고개를 끄덕인다. "유자차 주세요."');

  // 목록에서 B의 이름을 바꿔도 순서는 그대로
  await rename(page, "비 오는 찻집 채팅방 메뉴", "두 번째 방");
  await expect(rows(page).nth(0)).toContainText("두 번째 방");
  await expect(rows(page).nth(1)).toContainText("첫 번째 방");

  // 너무 긴 이름은 저장 버튼이 꺼진다
  await shown(page).getByRole("button", { name: "두 번째 방 채팅방 메뉴" }).click();
  await page.getByRole("menuitem", { name: "이름 바꾸기" }).click();
  const dialog = page.getByRole("dialog", { name: "이름 바꾸기" });
  await dialog.getByLabel("채팅방 이름").fill("가".repeat(51));
  await expect(dialog.getByText("51 / 50")).toBeVisible();
  await expect(dialog.getByRole("button", { name: "저장" })).toBeDisabled();
  await dialog.getByRole("button", { name: "취소" }).click();

  // A에서 다시 말하면 A가 맨 위로
  await rows(page).nth(1).getByRole("link").click();
  await expect(page).toHaveURL(roomA);
  await send(page, "따뜻하게요.");
  await page.goto("/rooms");
  await expect(rows(page).nth(0)).toContainText("첫 번째 방");
  await expect(rows(page).nth(0)).toContainText('"따뜻하게요."라고 하셨죠?');

  // 홈의 "최근 대화"에도 같은 순서로
  await page.goto("/");
  const recent = shown(page).getByRole("region", { name: "최근 대화" });
  await expect(recent.getByRole("link")).toHaveText(
    ["첫 번째 방", "두 번째 방"].map((t) => new RegExp(t)),
  );

  // 이름을 비우면 작품 제목으로
  await page.goto(roomA);
  await rename(page, "첫 번째 방 채팅방 메뉴", "");
  await expect(shown(page).getByRole("heading", { name: "비 오는 찻집" })).toBeVisible();

  // 채팅 화면에서 지우면 목록으로 가고, 그 방은 없다
  page.once("dialog", (d) => d.accept());
  await shown(page).getByRole("button", { name: "비 오는 찻집 채팅방 메뉴" }).click();
  await page.getByRole("menuitem", { name: "삭제" }).click();
  await expect(page).toHaveURL(/\/rooms$/);
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).nth(0)).toContainText("두 번째 방");
  await page.goto(roomA);
  await expect(shown(page).getByText("채팅방을 찾을 수 없어요")).toBeVisible();

  // 목록에서 취소하면 그대로, 확인하면 사라진다
  await page.goto("/rooms");
  page.once("dialog", (d) => d.dismiss());
  await shown(page).getByRole("button", { name: "두 번째 방 채팅방 메뉴" }).click();
  await page.getByRole("menuitem", { name: "삭제" }).click();
  await expect(rows(page)).toHaveCount(1);
  page.once("dialog", (d) => d.accept());
  await shown(page).getByRole("button", { name: "두 번째 방 채팅방 메뉴" }).click();
  await page.getByRole("menuitem", { name: "삭제" }).click();
  await expect(shown(page).getByText(/아직 채팅방이 없어요/)).toBeVisible();

  // 작품 상세의 "이어서 대화하기"도 비었다
  await page.goto(storyUrl);
  await expect(shown(page).getByRole("region", { name: "이어서 대화하기" })).toHaveCount(0);
});

test("남의 채팅방은 목록에 없다", async ({ page, context, baseURL, browser }) => {
  const storyUrl = await setUp(page, context, baseURL!);
  await startRoom(page, storyUrl);

  const other = await browser.newContext({ baseURL });
  const otherPage = await other.newPage();
  await signInAs(other, baseURL!, { id: randomUUID(), email: "other@example.com" });
  await otherPage.goto("/onboarding");
  await shown(otherPage).getByLabel("닉네임").fill("남");
  await otherPage.getByRole("button", { name: "시작하기" }).click();
  await expect(otherPage).toHaveURL(/\/$/);
  await otherPage.goto("/rooms");
  await expect(shown(otherPage).getByText(/아직 채팅방이 없어요/)).toBeVisible();
  await other.close();
});

test("뒤로 가기로 돌아와도 목록이 새로 보인다(새로고침 없이)", async ({
  page,
  context,
  baseURL,
}) => {
  const storyUrl = await setUp(page, context, baseURL!);

  // 홈 → 작품 → 대화 시작 → 뒤로(작품) → 뒤로(홈)
  await page.goto("/");
  await expect(shown(page).getByRole("region", { name: "최근 대화" })).toHaveCount(0);
  await shown(page)
    .getByRole("link", { name: /비 오는 찻집/ })
    .click();
  await expect(page).toHaveURL(storyUrl);
  await expect(shown(page).getByRole("region", { name: "이어서 대화하기" })).toHaveCount(0);
  await shown(page).getByRole("button", { name: "대화 시작" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  const roomA = page.url();
  await expect(shown(page).getByRole("textbox", { name: "메시지" })).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(storyUrl);
  await expect(
    shown(page).getByRole("region", { name: "이어서 대화하기" }).getByRole("link"),
  ).toHaveCount(1);
  await page.goBack();
  await expect(page).toHaveURL(/\/$/);
  await expect(
    shown(page).getByRole("region", { name: "최근 대화" }).getByRole("link"),
  ).toHaveCount(1);

  // 방을 하나 더 만들고 /rooms → 아래쪽(A)에 들어가 말하기 → 뒤로 → A가 맨 위
  await startRoom(page, storyUrl);
  await rename(page, "비 오는 찻집 채팅방 메뉴", "두 번째 방");
  await page.goto("/rooms");
  await expect(rows(page).nth(0)).toContainText("두 번째 방");
  await rows(page).nth(1).getByRole("link").click();
  await expect(page).toHaveURL(roomA);
  await send(page, "다녀왔어요.");
  await page.goBack();
  await expect(page).toHaveURL(/\/rooms$/);
  await expect(rows(page).nth(0)).toContainText('"다녀왔어요."라고 하셨죠?');
  await expect(rows(page).nth(1)).toContainText("두 번째 방");
});
