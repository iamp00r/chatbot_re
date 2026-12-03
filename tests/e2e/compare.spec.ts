import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { signInAs } from "./support/session";

/**
 * 모델 블라인드 비교(M1-13). E2E는 가짜 모델이라 후보 4개(기본: 채팅 모델 2개 × 프롬프트 v2/v3, M2 묶음 C2)가 같은 가짜 답을 하지만,
 * 이름표(A~D)·점수·공개 흐름과 "공개 전에는 모델·프롬프트 버전이 화면에 없다", 공개 뒤 자동 검사 표(M1-14)를 확인한다.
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

test("비교 시작 → 대본 대사 보내기 → 이름 가린 답에 점수 → 공개하면 모델과 결과·자동 검사", async ({
  page,
  context,
  baseURL,
}) => {
  await signUp(page, context, baseURL!, "비교러");
  await page.getByRole("link", { name: "모델 비교" }).click();
  await expect(page).toHaveURL(/\/compare$/);
  await expect(page.getByText("아직 비교가 없어요.")).toBeVisible();

  await page.getByRole("button", { name: "새 비교 시작" }).click();
  await expect(page).toHaveURL(/\/compare\/[0-9a-f-]{36}$/);
  const main = shown(page);

  // 첫 턴 대사는 대본으로 미리 채워져 있다
  const box = main.getByRole("textbox", { name: "내 대사" });
  await expect(box).toHaveValue(/비가 갑자기 너무 와서요/);
  await expect(main.getByText("턴 1 / 20")).toBeVisible();

  // 고쳐 보내면 그 대사가 모든 후보에 간다(가짜 모델은 받은 말을 되풀이한다)
  await box.fill("안녕하세요, 잠깐 비 좀 피할게요.");
  await main.getByRole("button", { name: "모두에게 보내기" }).click();
  for (const label of ["A", "B", "C", "D"]) {
    const card = main.getByRole("article", { name: `턴 1 ${label}` });
    await expect(card).toContainText("잠깐 비 좀 피할게요");
    await expect(card).toContainText("첫 글자");
  }
  // 공개 전에는 모델 이름이 화면에 없다
  await expect(main).not.toContainText("gemini");
  await expect(main).not.toContainText("claude");
  await expect(main).not.toContainText("추론");
  await expect(main).not.toContainText("v2");
  await expect(main).not.toContainText("v3");

  // 다음 턴은 대본 2번째 줄
  await expect(box).toHaveValue(/읽을 만한 책 하나 추천/);
  await expect(main.getByText("턴 2 / 20")).toBeVisible();

  // 점수: A에 캐릭터 유지 5점, 같은 점수를 다시 누르면 지워진다
  const a = main.getByRole("article", { name: "턴 1 A" });
  const five = a.getByRole("button", { name: "캐릭터 유지 5점" });
  await five.click();
  await expect(five).toHaveAttribute("aria-pressed", "true");
  await five.click();
  await expect(five).toHaveAttribute("aria-pressed", "false");
  await five.click();
  await a.getByRole("button", { name: "몰입감 4점" }).click();
  await expect(a.getByRole("button", { name: "몰입감 4점" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );

  // 새로고침해도 점수가 남는다
  await page.reload();
  await expect(
    shown(page)
      .getByRole("article", { name: "턴 1 A" })
      .getByRole("button", { name: "캐릭터 유지 5점" }),
  ).toHaveAttribute("aria-pressed", "true");

  // 공개
  await shown(page).getByRole("button", { name: "결과 공개" }).click();
  await expect(page.getByRole("dialog")).toContainText("공개한 뒤에는 점수를 고치거나");
  await page.getByRole("dialog").getByRole("button", { name: "공개" }).click();

  const results = shown(page).getByRole("region", { name: "비교 결과" });
  await expect(results).toBeVisible();
  await expect(results).toContainText("anthropic:claude-sonnet-5-5 · 프롬프트 v2");
  await expect(results).toContainText("google:gemini-3.5-flash · 프롬프트 v3");
  await expect(results.getByRole("row")).toHaveCount(5); // 머리 + 후보 4
  // 자동 검사(M1-14): 가짜 답 "*고개를 끄덕인다.* \"…\"라고 하셨죠?"는 형식을 지켜 걸리는 게 없다
  const checks = shown(page).getByRole("region", { name: "자동 검사" });
  await expect(checks.getByRole("row")).toHaveCount(5);
  await expect(checks.getByRole("row").nth(1)).toContainText("0개 답");
  await expect(checks.getByRole("row").nth(1)).toContainText("0 / 1문장");
  await expect(checks).not.toContainText("걸린 예시 보기");
  // 공개 뒤에는 입력칸이 없고 점수 버튼이 잠긴다
  await expect(shown(page).getByRole("textbox", { name: "내 대사" })).toHaveCount(0);
  await expect(
    shown(page).getByRole("article", { name: "턴 1 A" }).getByRole("button", { name: "길이 3점" }),
  ).toBeDisabled();

  // 목록에는 공개된 모델이 보인다
  await page.goto("/compare");
  await expect(shown(page).getByRole("link", { name: /공개됨/ })).toContainText("1 / 20턴");

  // 지우기
  await shown(page)
    .getByRole("link", { name: /공개됨/ })
    .click();
  await shown(page).getByRole("button", { name: "이 비교 지우기" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "지우기" }).click();
  await expect(page).toHaveURL(/\/compare$/);
  await expect(shown(page).getByText("아직 비교가 없어요.")).toBeVisible();
});
