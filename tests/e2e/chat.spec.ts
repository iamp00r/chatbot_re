import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { signInAs } from "./support/session";

/**
 * M1-5 스트리밍 답변. LLM은 가짜 모델(E2E_FAKE_LLM=1, src/lib/llm/fake.ts)이
 * 사용자 말을 받아 `*고개를 끄덕인다.* "…"라고 하셨죠? …`로 답하고, "길게"가 있으면 천천히 길게 답한다.
 */

function shown(page: Page) {
  return page.locator("main").filter({ visible: true });
}

async function startRoom(page: Page, context: BrowserContext, baseURL: string) {
  await signInAs(context, baseURL, { id: randomUUID(), email: "chat@example.com" });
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

  await shown(page).getByRole("button", { name: "대화 시작" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
}

test("메시지를 보내면 답이 흘러나오고, 새로고침해도 남는다", async ({ page, context, baseURL }) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const messages = room.getByRole("list", { name: "대화" }).getByRole("listitem");
  await expect(messages).toHaveCount(2);

  const input = room.getByRole("textbox", { name: "메시지" });
  await input.fill("유자차 한 잔 주세요.");
  await input.press("Enter");
  await expect(input).toHaveValue("");

  const reply = '리아*고개를 끄덕인다.* "유자차 한 잔 주세요."라고 하셨죠? 천천히 말씀해 주세요.';
  await expect(messages).toHaveText([
    "문에 달린 종이 울린다.",
    "리아어서 오세요.",
    "손님유자차 한 잔 주세요.",
    reply,
  ]);
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();

  // 새로고침해도 내 메시지와 답장이 그대로
  await page.reload();
  await expect(shown(page).getByRole("list", { name: "대화" }).getByRole("listitem")).toHaveText([
    "문에 달린 종이 울린다.",
    "리아어서 오세요.",
    "손님유자차 한 잔 주세요.",
    reply,
  ]);
});

test("중단 버튼을 누르면 멈추고, 받은 데까지 저장된다", async ({ page, context, baseURL }) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const input = room.getByRole("textbox", { name: "메시지" });
  await input.fill("이야기를 길게 들려주세요.");
  await room.getByRole("button", { name: "보내기" }).click();

  const last = room.getByRole("list", { name: "대화" }).getByRole("listitem").last();
  await expect(last).toContainText("이야기가 길어질");
  await room.getByRole("button", { name: "중단" }).click();
  await expect(last).toContainText("중단됨");
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();

  const partial = (await last.locator("p").innerText()).trim();
  expect(partial.length).toBeLessThan(200); // 끝까지 받았다면 수백 자

  // 서버가 중단 시점까지의 글을 저장했다
  await expect
    .poll(
      async () => {
        await page.reload();
        const saved = shown(page).getByRole("list", { name: "대화" }).getByRole("listitem").last();
        return (await saved.locator("p").innerText()).trim();
      },
      { timeout: 10_000 },
    )
    .toBe(partial);
});

test("빈 메시지는 보낼 수 없고, 2,000자를 넘으면 막는다", async ({ page, context, baseURL }) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const send = room.getByRole("button", { name: "보내기" });
  await expect(send).toBeDisabled();
  await room.getByRole("textbox", { name: "메시지" }).fill("가".repeat(2001));
  await expect(send).toBeDisabled();
  await expect(room.getByText("2,001 / 2,000")).toBeVisible();
});

test("로그인하지 않으면 생성 API는 401", async ({ request }) => {
  const res = await request.post(`/api/rooms/${randomUUID()}/generate`, {
    data: { mode: "reply", userMessage: { content: "안녕" } },
  });
  expect(res.status()).toBe(401);
});
