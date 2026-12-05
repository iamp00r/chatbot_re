import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { items, shown, transcript } from "./support/chat";
import { seedRoom } from "./support/seed";

/**
 * M3 묶음 A 여럿이 대화한다. 리아(첫 캐릭터)와 도현(둘째)이 함께 나오는 작품의 방.
 * 가짜 LLM은 누가 말하든 `*고개를 끄덕인다.* "…"라고 하셨죠?`로 답하므로, 화자는 메시지 이름으로 확인한다.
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

/** 답(과 이어 말하기)이 끝나 입력을 받을 수 있다. 입력칸이 비면 버튼은 "이어 말하기" */
async function idle(page: Page) {
  await expect(shown(page).getByRole("button", { name: "이어 말하기" })).toBeVisible({
    timeout: 15_000,
  });
}

/** 마지막 메시지의 이름(화자) */
async function lastSpeaker(page: Page) {
  const lines = await transcript(page);
  return lines.at(-1) ?? "";
}

test("인트로의 {{char2}} 줄은 둘째 캐릭터, 이름을 부르면 그 캐릭터가 답한다", async ({
  page,
  context,
  baseURL,
}) => {
  await startGroupRoom(page, context, baseURL!);
  const room = shown(page);
  await expect
    .poll(() => transcript(page))
    .toEqual(["문에 달린 종이 울린다.", "리아어서 오세요.", "도현손님이다!"]);

  const input = room.getByRole("textbox", { name: "메시지" });
  await input.fill("리아 씨, 메뉴 좀 보여 주세요.");
  await input.press("Enter");
  await expect(items(page)).toHaveCount(5);
  await expect.poll(() => lastSpeaker(page)).toMatch(/^리아/);

  await idle(page);
  await input.fill("도현아, 너는 뭐 마실래?");
  await input.press("Enter");
  await expect(items(page)).toHaveCount(7);
  await expect.poll(() => lastSpeaker(page)).toMatch(/^도현/);
});

test("아바타로 다음 화자를 고르고, 입력칸이 비면 그 캐릭터가 이어 말한다", async ({
  page,
  context,
  baseURL,
}) => {
  await startGroupRoom(page, context, baseURL!);
  const room = shown(page);
  const bar = room.getByTestId("cast-bar");
  await expect(items(page)).toHaveCount(3);

  // 이름은 리아를 불렀어도, 고른 화자(도현)가 먼저
  await bar.getByRole("button", { name: /도현/ }).click();
  await expect(bar.getByRole("button", { name: /도현/ })).toHaveAttribute("aria-pressed", "true");
  const input = room.getByRole("textbox", { name: "메시지" });
  await input.fill("리아 씨 말고 다른 분?");
  await input.press("Enter");
  await expect(items(page)).toHaveCount(5);
  await expect.poll(() => lastSpeaker(page)).toMatch(/^도현/);

  // 보낸 뒤에는 고른 화자가 풀린다 → 리아를 골라 빈 입력칸으로 이어 말하기
  await idle(page);
  await bar.getByRole("button", { name: /리아/ }).click();
  await room.getByRole("button", { name: "이어 말하기" }).click();
  await expect(items(page)).toHaveCount(6);
  await expect.poll(() => lastSpeaker(page)).toMatch(/^리아/);

  // 새로고침해도 남는다(저장이 끝난 뒤)
  await idle(page);
  await page.reload();
  await expect(items(page)).toHaveCount(6);
  await expect.poll(() => lastSpeaker(page)).toMatch(/^리아/);
});

test("장면에서 뺀 캐릭터는 이름을 불러도 답하지 않고, 이어 말하기 횟수만큼 끼어든다", async ({
  page,
  context,
  baseURL,
}) => {
  await startGroupRoom(page, context, baseURL!);
  const room = shown(page);
  const bar = room.getByTestId("cast-bar");
  await expect(items(page)).toHaveCount(3);

  // 도현을 장면에서 뺀다 → 자리 비움, 고를 수 없음
  await bar.getByRole("button", { name: "장면" }).click();
  const menu = page.getByRole("menu");
  await menu.getByRole("menuitemcheckbox", { name: "도현" }).click();
  // 마지막 한 명(리아)은 뺄 수 없다
  await expect(menu.getByRole("menuitemcheckbox", { name: "리아" })).toBeDisabled();
  await page.keyboard.press("Escape");
  await expect(bar.getByRole("button", { name: /도현.*자리 비움/ })).toBeDisabled();

  const input = room.getByRole("textbox", { name: "메시지" });
  await input.fill("도현아, 어디 갔어?");
  await input.press("Enter");
  await expect(items(page)).toHaveCount(5);
  await expect.poll(() => lastSpeaker(page)).toMatch(/^리아/);
  await idle(page);

  // 새로고침해도 장면 설정이 남는다 → 다시 넣고, 이어 말하기 1번
  await page.reload();
  await expect(bar.getByRole("button", { name: /도현.*자리 비움/ })).toBeDisabled();
  await bar.getByRole("button", { name: "장면" }).click();
  await menu.getByRole("menuitemcheckbox", { name: "도현" }).click();
  await menu.getByRole("menuitemradio", { name: "1번" }).click();
  await page.keyboard.press("Escape");
  // 저장(서버 액션)이 끝난 뒤 보내도록, 새로고침해서 저장된 값을 확인한다
  await expect
    .poll(async () => {
      await page.reload();
      return (
        (await bar.getByRole("button", { name: "도현" }).isEnabled()) &&
        (await bar.getByRole("button", { name: /장면.*이어 1/ }).isVisible())
      );
    })
    .toBe(true);

  // 리아를 불러 답하게 하면, 이어서 도현이 끼어든다(같은 캐릭터가 연달아 말하지 않음)
  await input.fill("리아 씨, 오늘 차는 뭐예요?");
  await input.press("Enter");
  await expect(items(page)).toHaveCount(8, { timeout: 15_000 });
  await idle(page);
  await expect
    .poll(async () => (await transcript(page)).slice(-2).map((l) => l.slice(0, 2)))
    .toEqual(["리아", "도현"]);

  await page.reload();
  await expect(items(page)).toHaveCount(8, { timeout: 15_000 });
  await idle(page);
  await expect(bar.getByRole("button", { name: /장면.*이어 1/ })).toBeVisible();
});
