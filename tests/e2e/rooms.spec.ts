import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { items, transcript } from "./support/chat";
import { signInAs } from "./support/session";

/** 보이는 화면만(Next.js가 떠난 화면을 숨겨 DOM에 남기므로). characters.spec.ts 참고 */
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

async function createCharacter(page: Page, name: string) {
  await page.goto("/characters/new");
  await page.getByRole("textbox", { name: "이름", exact: true }).fill(name);
  await page.getByRole("textbox", { name: "1번째 줄 내용" }).fill("메뉴 좀 보여 주세요.");
  await page.getByRole("textbox", { name: "2번째 줄 내용" }).fill("오늘은 유자차가 좋아요.");
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/characters$/);
}

/** 인트로: 내레이션 → 캐릭터 → 나 */
async function createStory(page: Page, title: string) {
  await page.goto("/stories/new");
  const form = shown(page);
  await form.getByRole("textbox", { name: "제목" }).fill(title);
  await form.getByRole("textbox", { name: "1번째 줄 내용" }).fill("문에 달린 종이 울린다.");
  await form.getByRole("textbox", { name: "2번째 줄 내용" }).fill("어서 오세요.");
  await form.getByRole("button", { name: "+ 나" }).click();
  await form.getByRole("textbox", { name: "3번째 줄 내용" }).fill("우산을 접는다.");
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/stories\/[0-9a-f-]{36}$/);
}

async function createPersona(page: Page, name: string) {
  await page.goto("/personas/new");
  await shown(page).getByRole("textbox", { name: "이름", exact: true }).fill(name);
  await shown(page).getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/personas$/);
}

test("홈의 내 작품 → 작품 상세에서 대화 시작 → 기본 페르소나, 인트로가 첫 메시지", async ({
  page,
  context,
  baseURL,
  browser,
}) => {
  await signUp(page, context, baseURL!, "이야기꾼");
  await expect(shown(page).getByText("아직 작품이 없어요.")).toBeVisible();

  await createCharacter(page, "리아");
  await createStory(page, "비 오는 찻집");
  await createPersona(page, "하윤"); // 첫 페르소나 → 기본
  await createPersona(page, "도윤");

  // 홈: 내 작품 카드
  await page.goto("/");
  const card = shown(page).getByRole("link", { name: /비 오는 찻집/ });
  await expect(card).toContainText("리아");
  await card.click();
  await expect(page).toHaveURL(/\/stories\/[0-9a-f-]{36}$/);
  const storyUrl = page.url();

  // 기본 페르소나가 미리 골라져 있다
  const persona = shown(page).getByRole("combobox", { name: "나의 페르소나" });
  await expect(persona.locator("option:checked")).toHaveText("하윤 (기본)");
  await shown(page).getByRole("button", { name: "대화 시작" }).click();

  // 채팅 화면: 인트로가 줄마다 메시지로, 순서대로
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  const room = shown(page);
  await expect(room.getByRole("heading", { name: "비 오는 찻집" })).toBeVisible();
  await expect(room.getByText("리아 · 나: 하윤")).toBeVisible();
  await expect(items(page)).toHaveCount(3);
  await expect
    .poll(() => transcript(page))
    .toEqual(["문에 달린 종이 울린다.", "리아어서 오세요.", "하윤우산을 접는다."]);

  // 다른 페르소나를 골라 시작할 수도 있다
  await page.goto(storyUrl);
  await shown(page)
    .getByRole("combobox", { name: "나의 페르소나" })
    .selectOption({ label: "도윤" });
  await shown(page).getByRole("button", { name: "대화 시작" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  await expect(shown(page).getByText("리아 · 나: 도윤")).toBeVisible();
  const roomUrl = page.url();

  // 작품 상세의 "이어서 대화하기"에 두 방이 보이고, 눌러서 다시 들어간다
  await page.goto(storyUrl);
  const roomLinks = shown(page).getByRole("region", { name: "이어서 대화하기" }).getByRole("link");
  await expect(roomLinks).toHaveCount(2);
  await expect(roomLinks.first()).toContainText("나: 도윤");
  await roomLinks.last().click();
  await expect(shown(page).getByText("리아 · 나: 하윤")).toBeVisible();

  // 남은 내 채팅방을 볼 수 없다
  const other = await browser.newContext({ baseURL });
  const otherPage = await other.newPage();
  await signUp(otherPage, other, baseURL!, "남");
  await otherPage.goto(roomUrl);
  await expect(shown(otherPage).getByText("채팅방을 찾을 수 없어요")).toBeVisible();
  await other.close();
});

test("페르소나가 없으면 닉네임으로 시작한다", async ({ page, context, baseURL }) => {
  await signUp(page, context, baseURL!, "무명씨");
  await createCharacter(page, "리아");
  await createStory(page, "비 오는 찻집");

  await expect(
    shown(page).getByText(/페르소나가 없어 닉네임\(무명씨\)으로 대화해요/),
  ).toBeVisible();
  await shown(page).getByRole("button", { name: "대화 시작" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  await expect(shown(page).getByText("리아 · 나: 무명씨")).toBeVisible();
  await expect(shown(page).getByText("무명씨", { exact: true })).toBeVisible();
});
