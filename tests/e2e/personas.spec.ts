import { randomUUID } from "node:crypto";

import { expect, test, type Page } from "@playwright/test";

import { signInAs } from "./support/session";

/** 보이는 화면만(Next.js가 떠난 화면을 숨겨 DOM에 남기므로). characters.spec.ts 참고 */
function shown(page: Page) {
  return page.locator("main").filter({ visible: true });
}

function rows(page: Page) {
  return shown(page).getByRole("listitem");
}

async function createPersona(page: Page, name: string, description = "", makeDefault = false) {
  await page.goto("/personas/new");
  await shown(page).getByRole("textbox", { name: "이름", exact: true }).fill(name);
  if (description) await shown(page).getByRole("textbox", { name: "설명" }).fill(description);
  if (makeDefault)
    await shown(page)
      .getByRole("checkbox", { name: /기본 페르소나로 정하기/ })
      .check();
  await shown(page).getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/personas$/);
}

test("페르소나 만들기 → 첫 것은 기본 → 기본 바꾸기 → 수정 → 기본 지우면 다른 것이 기본", async ({
  page,
  context,
  baseURL,
}) => {
  await signInAs(context, baseURL!, { id: randomUUID(), email: "persona@example.com" });
  await page.goto("/onboarding");
  await shown(page).getByLabel("닉네임").fill("나그네");
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(page).toHaveURL(/\/$/);

  await page.getByRole("link", { name: "내 페르소나" }).click();
  await expect(shown(page).getByText("아직 페르소나가 없어요.")).toBeVisible();
  await expect(shown(page).getByText("나그네")).toBeVisible();

  // 필수 칸·글자 수
  await page.getByRole("link", { name: "새 페르소나" }).click();
  await expect(shown(page).getByText("첫 페르소나는 기본 페르소나가 돼요.")).toBeVisible();
  await shown(page).getByRole("button", { name: "만들기" }).click();
  await expect(shown(page).getByText("이름을 입력하세요.")).toBeVisible();
  await shown(page).getByRole("textbox", { name: "이름", exact: true }).fill("가".repeat(31));
  await expect(shown(page).getByText("31 / 30자 (1자 초과)")).toBeVisible();
  await expect(shown(page).getByRole("button", { name: "만들기" })).toBeDisabled();

  // 첫 페르소나는 자동으로 기본
  await createPersona(page, "하윤", "스물다섯 살 대학원생");
  await expect(rows(page)).toHaveCount(1);
  await expect(rows(page).first()).toContainText("하윤");
  await expect(rows(page).first()).toContainText("기본");

  // 둘째는 기본이 아니다 → "기본으로" 누르면 바뀐다
  await createPersona(page, "도윤");
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText("하윤");
  await page.getByRole("button", { name: "도윤을 기본으로" }).click();
  await expect(rows(page).first()).toContainText("도윤");
  await expect(rows(page).first()).toContainText("기본");
  await expect(page.getByRole("button", { name: "하윤을 기본으로" })).toBeVisible();

  // 만들면서 기본으로 정하기
  await createPersona(page, "서아", "", true);
  await expect(rows(page).first()).toContainText("서아");
  await expect(shown(page).getByText("기본", { exact: true })).toHaveCount(1);

  // 수정
  await shown(page).getByRole("link", { name: /하윤/ }).click();
  await expect(page.getByRole("heading", { name: "페르소나 수정" })).toBeVisible();
  await expect(shown(page).getByRole("textbox", { name: "설명" })).toHaveValue(
    "스물다섯 살 대학원생",
  );
  await shown(page).getByRole("textbox", { name: "설명" }).fill("안경을 쓴 대학원생");
  await shown(page).getByRole("button", { name: "저장" }).click();
  await expect(page).toHaveURL(/\/personas$/);
  await expect(shown(page).getByText("안경을 쓴 대학원생")).toBeVisible();

  // 기본(서아)을 지우면 가장 최근에 고친 하윤이 기본이 된다
  await shown(page).getByRole("link", { name: /서아/ }).click();
  await expect(shown(page).getByText("기본 페르소나예요.")).toBeVisible();
  page.once("dialog", (d) => d.accept());
  await shown(page).getByRole("button", { name: "지우기" }).click();
  await expect(page).toHaveURL(/\/personas$/);
  await expect(rows(page)).toHaveCount(2);
  await expect(rows(page).first()).toContainText("하윤");
  await expect(rows(page).first()).toContainText("기본");
});
