import { expect, test, type Page } from "@playwright/test";

import { items, openMenu, shown, transcript } from "./support/chat";
import { seedRoom } from "./support/seed";

/**
 * 채팅 UI 다듬기(#88): 다크 모드, 스크롤해도 붙어 있는 머리, 맨 위로·맨 아래로·책갈피, 채팅방 안 페르소나.
 * 데이터는 chat.spec과 같다(닉네임 "손님", 캐릭터 "리아", 인트로 2줄).
 */

async function say(page: Page, text: string) {
  const input = shown(page).getByRole("textbox", { name: "메시지" });
  await input.fill(text);
  await input.press("Enter");
  await expect(shown(page).getByText(`"${text}"라고 하셨죠?`)).toBeVisible();
  await expect(shown(page).getByRole("button", { name: "보내기" })).toBeVisible();
}

const isDark = (page: Page) =>
  page.evaluate(() => document.documentElement.classList.contains("dark"));

test("다크 모드: 채팅 머리에서 고르면 바로 바뀌고, 새로고침·다른 화면에서도 유지된다", async ({
  page,
  context,
  baseURL,
}) => {
  await page.emulateMedia({ colorScheme: "light" });
  await seedRoom(page, context, baseURL!);
  expect(await isDark(page)).toBe(false);

  await shown(page).getByRole("button", { name: "화면 테마" }).click();
  await page.getByRole("menuitemradio", { name: "다크" }).click();
  await expect.poll(() => isDark(page)).toBe(true);

  // 새로고침해도 첫 그리기부터 어둡다(스크립트가 React보다 먼저)
  await page.reload();
  expect(await isDark(page)).toBe(true);
  await page.goto("/");
  expect(await isDark(page)).toBe(true);

  // 기기 설정: 기기가 밝으면 밝게, 어두워지면 따라간다
  await shown(page).getByRole("button", { name: "화면 테마" }).click();
  await page.getByRole("menuitemradio", { name: "기기 설정" }).click();
  await expect.poll(() => isDark(page)).toBe(false);
  await page.emulateMedia({ colorScheme: "dark" });
  await expect.poll(() => isDark(page)).toBe(true);
});

test("긴 대화: 머리는 위에 붙어 있고, 맨 위로·맨 아래로, 책갈피로 옮겨 간다(새로고침해도 남는다)", async ({
  page,
  context,
  baseURL,
}) => {
  await seedRoom(page, context, baseURL!);
  await page.setViewportSize({ width: 1280, height: 480 });
  for (const text of ["유자차 한 잔 주세요.", "창가 자리 비어 있나요?", "비가 언제 그칠까요?"]) {
    await say(page, text);
  }
  const header = shown(page).locator("#room-header");
  const nav = shown(page);

  // 새 답이 오면 맨 아래 → 머리는 그대로 화면 맨 위에
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  await expect(header).toBeInViewport();
  expect((await header.boundingBox())?.y).toBe(0);
  await expect(nav.getByRole("button", { name: "맨 아래로" })).toHaveCount(0);

  // 둘째 메시지("어서 오세요")에 책갈피 → 이름 옆 표시
  const menu = await openMenu(page, 1);
  await menu.getByRole("menuitem", { name: "책갈피" }).click();
  await expect(items(page).nth(1).getByRole("img", { name: "책갈피" })).toBeVisible();

  // 맨 아래로 → 맨 위로(끝에 닿으면 그 방향 버튼은 숨는다)
  await nav.getByRole("button", { name: "맨 아래로" }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  await expect(nav.getByRole("button", { name: "맨 아래로" })).toHaveCount(0);
  await nav.getByRole("button", { name: "맨 위로" }).click();
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBe(0);
  await expect(nav.getByRole("button", { name: "맨 위로" })).toHaveCount(0);

  // 새로고침해도 책갈피가 남고, 목록에서 누르면 그 메시지가 머리 바로 아래에 온다
  await page.reload();
  await expect(items(page)).toHaveCount(8);
  await nav.getByRole("button", { name: "책갈피 1개" }).click();
  await page.getByRole("menuitem", { name: /리아\s*어서 오세요/ }).click();
  const target = items(page).nth(1);
  await expect(target).toBeInViewport();
  await expect
    .poll(async () => {
      const [h, t] = await Promise.all([header.boundingBox(), target.boundingBox()]);
      return Math.round((t?.y ?? 0) - ((h?.y ?? 0) + (h?.height ?? 0)));
    })
    .toBeGreaterThanOrEqual(0);

  // "지금 보는 곳에 책갈피"는 머리 바로 아래 메시지에 단다
  await nav.getByRole("button", { name: "책갈피 1개" }).click();
  await page.getByRole("menuitem", { name: "지금 보는 곳에 책갈피" }).click();
  await expect(nav.getByRole("button", { name: /^책갈피 [12]개$/ })).toBeVisible();

  // 빼기 → 표시가 사라진다
  const again = await openMenu(page, 1);
  await again.getByRole("menuitem", { name: "책갈피 빼기" }).click();
  await expect(items(page).nth(1).getByRole("img", { name: "책갈피" })).toHaveCount(0);
});

test("채팅방 안 페르소나: 새로 만들면 바로 고르고, 고치고, 바꾸고, 페르소나 없이도 된다", async ({
  page,
  context,
  baseURL,
}) => {
  await seedRoom(page, context, baseURL!, { personaWithPhoto: true });
  const room = shown(page);
  await expect(room.getByText("리아 · 나: 하윤")).toBeVisible();

  // 새 페르소나 → 만들면 이 방의 페르소나가 되고 대화 상자가 닫힌다
  await room.getByRole("button", { name: "나: 하윤" }).click();
  const dialog = page.getByRole("dialog", { name: "이 방의 페르소나" });
  await expect(dialog.getByRole("button", { name: "하윤: 지금 페르소나" })).toBeDisabled();
  await dialog.getByRole("button", { name: "새 페르소나 만들기" }).click();
  const form = page.getByRole("dialog", { name: "새 페르소나" });
  await form.getByRole("textbox", { name: "이름", exact: true }).fill("도윤");
  await form.getByRole("button", { name: "만들기" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(room.getByText("리아 · 나: 도윤")).toBeVisible();
  await expect(page).toHaveURL(/\/rooms\//);

  // 다음 말부터 새 이름
  await say(page, "유자차 한 잔 주세요.");
  await expect.poll(() => transcript(page)).toContain("도윤유자차 한 잔 주세요.");

  // 하윤 고치기 → 목록으로 돌아와 새 이름이 보인다(이 방은 여전히 도윤)
  await room.getByRole("button", { name: "나: 도윤" }).click();
  await dialog.getByRole("button", { name: "하윤 수정" }).click();
  const edit = page.getByRole("dialog", { name: "페르소나 수정" });
  await edit.getByRole("textbox", { name: "이름", exact: true }).fill("하윤이");
  await edit.getByRole("button", { name: "저장" }).click();
  await expect(dialog.getByRole("button", { name: "하윤이 고르기" })).toBeVisible();
  await expect(room.getByText("리아 · 나: 도윤")).toBeVisible();

  // 바꾸기
  await dialog.getByRole("button", { name: "하윤이 고르기" }).click();
  await expect(room.getByText("리아 · 나: 하윤이")).toBeVisible();

  // 페르소나 없이 → 닉네임, 새로고침해도 유지
  await room.getByRole("button", { name: "나: 하윤이" }).click();
  await dialog.getByRole("button", { name: "페르소나 없이 고르기" }).click();
  await expect(room.getByText("리아 · 나: 손님")).toBeVisible();
  await page.reload();
  await expect(room.getByText("리아 · 나: 손님")).toBeVisible();
});
