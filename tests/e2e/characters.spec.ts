import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

import { FAKE_SUPABASE_URL, signInAs } from "./support/session";

// 1×1 PNG(브라우저가 실제로 디코딩·리사이즈할 수 있는 이미지)
const PNG_1PX = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
  "base64",
);

/**
 * 보이는 화면만. Next.js(Cache Components)는 떠난 화면을 display:none으로 숨겨 DOM에 남기므로(Activity),
 * getByLabel·getByText는 숨겨진 화면의 같은 칸까지 찾는다(getByRole은 숨겨진 것을 빼고 찾는다).
 */
function shown(page: Page) {
  return page.locator("main").filter({ visible: true });
}

async function signUp(page: Page, context: BrowserContext, baseURL: string, nickname: string) {
  const id = randomUUID();
  await signInAs(context, baseURL, { id, email: `${nickname}@example.com` });
  await page.goto("/onboarding");
  await shown(page).getByLabel("닉네임").fill(nickname);
  await page.getByRole("button", { name: "시작하기" }).click();
  await expect(page).toHaveURL(/\/$/);
  return id;
}

test("캐릭터 만들기 → 목록 → 수정 → 지우기", async ({ page, context, baseURL }) => {
  const userId = await signUp(page, context, baseURL!, "제작자");

  await page.getByRole("link", { name: "내 캐릭터" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(shown(page).getByText("아직 만든 캐릭터가 없어요.")).toBeVisible();

  await page.getByRole("link", { name: "새 캐릭터" }).click();
  await expect(page.getByRole("heading", { name: "새 캐릭터" })).toBeVisible();

  // 예시 대화에 캐릭터 대사가 필수(새 폼은 [나, 캐릭터] 두 줄로 시작)
  await page.getByRole("textbox", { name: "이름", exact: true }).fill("리아");
  await expect(page.getByRole("combobox", { name: "2번째 줄 말하는 쪽" })).toHaveValue("char");
  await page.getByRole("textbox", { name: "1번째 줄 내용" }).fill("여기 메뉴는 뭐가 있어요?");
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(
    shown(page).getByText("예시 대화에 캐릭터 대사를 한 줄 이상 넣어 주세요."),
  ).toBeVisible();

  // 칸별 글자 수 표시(줄 머리표 포함), 예시 대화 2,000자 초과면 저장할 수 없다
  // 저장 형식: "{{user}}: 여기 메뉴는 뭐가 있어요?"(24자) + 줄바꿈(1) + "{{char}}: "(10) + 대사 = 35자 + 대사
  const example = page.getByRole("textbox", { name: "2번째 줄 내용" });
  await example.fill("가".repeat(1966));
  await expect(shown(page).getByText("2,001 / 2,000자 (1자 초과)")).toBeVisible();
  await expect(page.getByRole("button", { name: "만들기" })).toBeDisabled();
  await expect(
    shown(page).getByText("글자 수 한도를 넘은 칸이 있어 저장할 수 없어요."),
  ).toBeVisible();
  await example.fill("가".repeat(1965));
  await expect(shown(page).getByText("2,000 / 2,000자")).toBeVisible();
  await expect(page.getByRole("button", { name: "만들기" })).toBeEnabled();
  await expect(
    shown(page).getByText("예시 대화에 캐릭터 대사를 한 줄 이상 넣어 주세요."),
  ).toBeHidden();

  // 줄 추가: 내레이션 줄을 넣었다 지운다
  await page.getByRole("button", { name: "+ 내레이션" }).click();
  await expect(page.getByRole("combobox", { name: "3번째 줄 말하는 쪽" })).toHaveValue("narrator");
  await page.getByRole("button", { name: "3번째 줄 지우기" }).click();
  await expect(page.getByRole("textbox", { name: "3번째 줄 내용" })).toHaveCount(0);
  await shown(page).getByLabel("한 줄 소개").fill("비 오는 날의 찻집 주인");

  // 아바타: 브라우저에서 줄여 미리보기
  await shown(page).getByLabel("이미지 고르기").setInputFiles({
    name: "a.png",
    mimeType: "image/png",
    buffer: PNG_1PX,
  });
  await expect(shown(page).getByAltText("아바타 미리보기")).toHaveAttribute("src", /^blob:/);

  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  const item = page.getByRole("link", { name: /리아/ });
  await expect(item).toBeVisible();
  await expect(shown(page).getByText("비 오는 날의 찻집 주인")).toBeVisible();
  await expect(item.locator("img")).toHaveAttribute(
    "src",
    new RegExp(`^${FAKE_SUPABASE_URL}/storage/v1/object/public/avatars/${userId}/`),
  );

  // 수정: 저장된 값이 채워져 있다
  await item.click();
  await expect(page).toHaveURL(/\/characters\/[0-9a-f-]+\/edit$/);
  await expect(page.getByRole("textbox", { name: "이름", exact: true })).toHaveValue("리아");
  await expect(page.getByRole("textbox", { name: "1번째 줄 내용" })).toHaveValue(
    "여기 메뉴는 뭐가 있어요?",
  );
  await expect(page.getByRole("combobox", { name: "2번째 줄 말하는 쪽" })).toHaveValue("char");
  await expect(page.getByRole("textbox", { name: "2번째 줄 내용" })).toHaveValue("가".repeat(1965));
  await shown(page).getByLabel("한 줄 소개").fill("비 오는 날에만 문을 여는 찻집 주인");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(shown(page).getByText("비 오는 날에만 문을 여는 찻집 주인")).toBeVisible();

  // 지우기: 확인 창 → 목록이 비고 아바타 파일도 지워진다
  await page.getByRole("link", { name: /리아/ }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "지우기", exact: true }).last().click();
  await expect(page).toHaveURL(/\/characters$/);
  await expect(shown(page).getByText("아직 만든 캐릭터가 없어요.")).toBeVisible();
  const avatars: string[] = await (await fetch(`${FAKE_SUPABASE_URL}/__test/avatars`)).json();
  expect(avatars.filter((p) => p.startsWith(userId))).toEqual([]);
});

test("남의 캐릭터는 수정 화면이 열리지 않고 목록에도 없다", async ({ browser, baseURL }) => {
  const a = await browser.newContext();
  const pageA = await a.newPage();
  await signUp(pageA, a, baseURL!, "에이");
  await pageA.goto("/characters/new");
  await pageA.getByRole("textbox", { name: "이름", exact: true }).fill("비밀 캐릭터");
  await pageA.getByRole("textbox", { name: "2번째 줄 내용" }).fill("뭐야.");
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
  await expect(pageB.getByRole("textbox", { name: "이름", exact: true })).toHaveCount(0);
  await pageB.goto("/characters");
  await expect(shown(pageB).getByText("아직 만든 캐릭터가 없어요.")).toBeVisible();

  await a.close();
  await b.close();
});

test("저장하지 않고 나가면 확인 창 → 확인하면 수정 사항이 사라진다", async ({
  page,
  context,
  baseURL,
}) => {
  await signUp(page, context, baseURL!, "나가기");
  await page.goto("/characters/new");
  await page.getByRole("textbox", { name: "이름", exact: true }).fill("리아");
  await page.getByRole("textbox", { name: "2번째 줄 내용" }).fill("어서 오세요.");
  await shown(page).getByLabel("말투 요약").fill("해요체.");
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/characters$/);

  // 새 캐릭터 화면에 다시 들어가면 빈 폼이다(숨겨 둔 화면의 입력이 남지 않음)
  await page.getByRole("link", { name: "새 캐릭터" }).click();
  await expect(page.getByRole("textbox", { name: "이름", exact: true })).toHaveValue("");
  await page.getByRole("link", { name: "← 내 캐릭터" }).click();

  // 저장한 값이 수정 화면에 그대로
  await page.getByRole("link", { name: /리아/ }).click();
  await expect(shown(page).getByLabel("말투 요약")).toHaveValue("해요체.");
  const editUrl = page.url();

  // 고친 게 없으면 확인 창 없이 나간다
  let dialogs = 0;
  page.on("dialog", () => dialogs++);
  await page.getByRole("link", { name: "← 내 캐릭터" }).click();
  await expect(page).toHaveURL(/\/characters$/);
  expect(dialogs).toBe(0);
  page.removeAllListeners("dialog");

  // 한도를 넘게 고친 뒤 링크로 나가기: 취소하면 남고, 확인하면 나간다
  await page.getByRole("link", { name: /리아/ }).click();
  await page.getByRole("textbox", { name: "1번째 줄 내용" }).fill("가".repeat(2001));
  page.once("dialog", (d) => {
    expect(d.message()).toContain("저장하지 않은 수정 사항이 사라져요");
    void d.dismiss();
  });
  await page.getByRole("link", { name: "← 내 캐릭터" }).click();
  await expect(page).toHaveURL(editUrl);
  await expect(page.getByRole("textbox", { name: "1번째 줄 내용" })).toHaveValue("가".repeat(2001));

  page.once("dialog", (d) => void d.accept());
  await page.getByRole("link", { name: "← 내 캐릭터" }).click();
  await expect(page).toHaveURL(/\/characters$/);

  // 다시 들어가면 저장된 값으로 돌아와 있다
  await page.getByRole("link", { name: /리아/ }).click();
  await expect(page.getByRole("textbox", { name: "1번째 줄 내용" })).toHaveValue("어서 오세요.");
  await expect(shown(page).getByText("한도를 넘은 칸이 있어")).toBeHidden();

  // 브라우저 뒤로 가기도 확인 창을 띄운다(Navigation API)
  await shown(page).getByLabel("성격").fill("느긋하다.");
  // 취소하면 이동 자체가 없으므로 page.goBack()(이동을 기다림) 대신 history.back()을 부른다
  const dismissed = page.waitForEvent("dialog").then((d) => d.dismiss());
  await page.evaluate(() => history.back());
  await dismissed;
  await expect(page).toHaveURL(editUrl);
  await expect(shown(page).getByLabel("성격")).toHaveValue("느긋하다.");
  page.once("dialog", (d) => void d.accept());
  await page.goBack();
  await expect(page).toHaveURL(/\/characters$/);
  await page.goForward();
  await expect(page).toHaveURL(editUrl);
  await expect(shown(page).getByLabel("성격")).toHaveValue("");
});
