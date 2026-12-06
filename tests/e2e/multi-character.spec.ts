import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { items, shown, transcript } from "./support/chat";
import { seedRoom } from "./support/seed";

/**
 * M3 묶음 A 여럿이 대화한다. 리아(첫 캐릭터)와 도현(둘째)이 함께 나오는 작품의 방.
 * 가짜 LLM은 누가 말하든 `*고개를 끄덕인다.* "<받은 말>"라고 하셨죠?`로 답하므로(받은 말 = 마지막 user 턴 덩어리),
 * 화자는 메시지 이름으로 확인한다. 화자·장면을 고르는 화면은 없다(2026-12-06 검수) — 서버가 정하고 끼어든다.
 */
async function startGroupRoom(page: Page, context: BrowserContext, baseURL: string) {
  await seedRoom(page, context, baseURL, {
    extraCharacters: [{ name: "도현" }],
    story: {
      title: "둘이 있는 찻집",
      intro: [
        { role: "narrator", text: "문에 달린 종이 울린다." },
        { role: "char", text: "어서 오세요." },
        { role: "char", char: 2, text: "손님이다!" },
      ],
    },
  });
}

/** 답(과 끼어들기)이 끝나 입력을 받을 수 있다. 다인캐 방에서 입력칸이 비면 버튼은 "이어 말하기" */
async function idle(page: Page) {
  await expect(shown(page).getByRole("button", { name: "이어 말하기" })).toBeVisible({
    timeout: 15_000,
  });
}

/** 내 메시지 뒤에 말한 캐릭터들(이름), 순서대로 */
async function repliesAfter(page: Page, said: string) {
  const lines = await transcript(page);
  const at = lines.findIndex((l) => l === `손님${said}`);
  return lines.slice(at + 1).map((l) => l.slice(0, 2));
}

async function say(page: Page, text: string) {
  const input = shown(page).getByRole("textbox", { name: "메시지" });
  await input.fill(text);
  await input.press("Enter");
  await expect(items(page).filter({ hasText: text }).first()).toBeVisible();
  await idle(page);
}

test("인트로의 {{char2}} 줄은 둘째 캐릭터, 이름을 부르면 그 캐릭터가 답한다 — 화자 고르는 화면은 없다", async ({
  page,
  context,
  baseURL,
}) => {
  await startGroupRoom(page, context, baseURL!);
  const room = shown(page);
  await expect
    .poll(() => transcript(page))
    .toEqual(["문에 달린 종이 울린다.", "리아어서 오세요.", "도현손님이다!"]);
  await expect(room.getByTestId("cast-bar")).toHaveCount(0);
  await expect(room.getByRole("button", { name: "장면" })).toHaveCount(0);

  await say(page, "리아 씨, 메뉴 좀 보여 주세요.");
  expect((await repliesAfter(page, "리아 씨, 메뉴 좀 보여 주세요.")).at(0)).toBe("리아");

  await say(page, "도현아, 너는 뭐 마실래?");
  expect((await repliesAfter(page, "도현아, 너는 뭐 마실래?")).at(0)).toBe("도현");
});

test("답에 다른 캐릭터 이름이 나오면 그 캐릭터가 끼어든다(내 말 하나에 최대 2번), 새로고침해도 남는다", async ({
  page,
  context,
  baseURL,
}) => {
  await startGroupRoom(page, context, baseURL!);
  await expect(items(page)).toHaveCount(3);

  // 리아가 답하고(이름), 리아의 답(내 말을 따라 함)에 "도현"이 나와 도현이 끼어들고, 도현의 답에 "리아"가 나와
  // 리아가 한 번 더 — 내 말 하나에 끼어들기는 2번까지라 그다음은 멈춤
  const said = "리아 씨, 도현이도 불러 주세요.";
  await say(page, said);
  await expect.poll(() => repliesAfter(page, said)).toEqual(["리아", "도현", "리아"]);
  // 끼어들기가 이어져도 앞 답들은 받기가 끝난 모양(깜빡이는 커서 없음)
  await expect(items(page).locator(".animate-pulse")).toHaveCount(0);

  await page.reload();
  await expect(items(page)).toHaveCount(7);
  await expect.poll(() => repliesAfter(page, said)).toEqual(["리아", "도현", "리아"]);
});

test("입력칸이 비면 '이어 말하기'로 방금 말하지 않은 캐릭터가 이어 말한다", async ({
  page,
  context,
  baseURL,
}) => {
  await startGroupRoom(page, context, baseURL!);
  await expect(items(page)).toHaveCount(3);
  // 인트로 마지막은 도현 → 이어 말하기는 리아
  await shown(page).getByRole("button", { name: "이어 말하기" }).click();
  await expect(items(page).nth(3)).toBeVisible();
  await idle(page);
  await expect.poll(async () => (await transcript(page))[3]?.slice(0, 2)).toBe("리아");

  await page.reload();
  await expect.poll(async () => (await transcript(page))[3]?.slice(0, 2)).toBe("리아");
});
