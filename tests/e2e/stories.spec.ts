import { randomUUID } from "node:crypto";

import { expect, test, type BrowserContext, type Page } from "@playwright/test";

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

const EXAMPLE_LINE = "비 오는 날엔 따뜻한 유자차가 제일이에요. 한 잔 드릴까요?";

async function createCharacter(page: Page, name: string) {
  await page.goto("/characters/new");
  await page.getByRole("textbox", { name: "이름", exact: true }).fill(name);
  await page.getByRole("textbox", { name: "1번째 줄 내용" }).fill("여기 메뉴는 뭐가 있어요?");
  await page.getByRole("textbox", { name: "2번째 줄 내용" }).fill(EXAMPLE_LINE);
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(page).toHaveURL(/\/characters$/);
}

test("캐릭터가 없으면 작품을 만들기 전에 캐릭터부터 안내한다", async ({
  page,
  context,
  baseURL,
}) => {
  await signUp(page, context, baseURL!, "새내기");
  await page.getByRole("link", { name: "내 작품" }).click();
  await expect(shown(page).getByText("아직 만든 작품이 없어요.")).toBeVisible();
  await page.getByRole("link", { name: "새 작품" }).click();
  await expect(shown(page).getByText("먼저 캐릭터를 만들어 주세요.")).toBeVisible();
  await expect(page.getByRole("link", { name: "캐릭터 만들기" })).toBeVisible();
});

test("작품 만들기 → 링크 공유로 남이 보기 → 비공개로 바꾸기 → 지우기", async ({
  page,
  context,
  baseURL,
  browser,
}) => {
  await signUp(page, context, baseURL!, "작가");
  await createCharacter(page, "리아");

  await page.goto("/stories/new");
  await expect(page.getByRole("heading", { name: "새 작품" })).toBeVisible();
  // 캐릭터가 하나뿐이면 미리 골라져 있다
  await expect(page.getByRole("radio", { name: "리아", exact: true })).toBeChecked();

  // 필수 칸(제목·인트로)
  await page.getByRole("button", { name: "만들기" }).click();
  await expect(shown(page).getByText("제목을 입력하세요.")).toBeVisible();
  await expect(
    shown(page).getByText("인트로에 내레이션이나 캐릭터 줄을 한 줄 이상 넣어 주세요."),
  ).toBeVisible();

  const form = shown(page);
  await form.getByRole("textbox", { name: "제목" }).fill("비 오는 날의 찻집");
  await form.getByRole("textbox", { name: "소개글" }).fill("비 오는 날에만 여는 찻집 이야기");
  await form.getByRole("textbox", { name: "태그" }).fill("일상, 힐링");
  await expect(form.getByText("2 / 5개")).toBeVisible();
  await form.getByRole("textbox", { name: "세계관" }).fill("현대 서울의 골목");
  await form.getByRole("textbox", { name: "시작 상황" }).fill("퇴근길 비를 피해 들어왔다");
  // 관계는 고른 캐릭터마다 적는다
  await form.getByRole("textbox", { name: "나와 리아의 관계" }).fill("처음 만난 손님과 주인");

  // 글자 수 한도
  const title = form.getByRole("textbox", { name: "제목" });
  await title.fill("가".repeat(51));
  await expect(form.getByText("51 / 50자 (1자 초과)")).toBeVisible();
  await expect(page.getByRole("button", { name: "만들기" })).toBeDisabled();
  await title.fill("비 오는 날의 찻집");

  // 인트로: 줄마다 말하는 쪽을 고른다(새 작품은 [내레이션, 캐릭터]로 시작)
  await expect(form.getByRole("combobox", { name: "1번째 줄 말하는 쪽" })).toHaveValue("narrator");
  await expect(form.getByRole("combobox", { name: "2번째 줄 말하는 쪽" })).toHaveValue("char");
  await form.getByRole("textbox", { name: "1번째 줄 내용" }).fill("문에 달린 종이 울린다.");
  // 예시 대화와 겹치면 경고(저장은 가능)
  const charLine = form.getByRole("textbox", { name: "2번째 줄 내용" });
  await charLine.fill(`어서 오세요. ${EXAMPLE_LINE}`);
  await expect(form.getByText(/리아의 예시 대화 .*와 많이 겹쳐요/)).toBeVisible();
  await charLine.fill("어서 오세요. 오늘은 손님이 처음이네요.");
  await expect(form.getByText(/많이 겹쳐요/)).toBeHidden();
  // "나"의 줄도 넣을 수 있다
  await form.getByRole("button", { name: "+ 나" }).click();
  await form.getByRole("textbox", { name: "3번째 줄 내용" }).fill("우산을 털며 자리에 앉는다.");

  await form.getByRole("radio", { name: /링크 공유/ }).check();
  await page.getByRole("button", { name: "만들기" }).click();

  // 작품 보기로 이동: 링크 공유 안내 + 줄 단위 인트로
  await expect(page).toHaveURL(/\/stories\/[0-9a-f-]{36}$/);
  const storyUrl = page.url();
  const view = shown(page);
  await expect(view.getByRole("heading", { name: "비 오는 날의 찻집" })).toBeVisible();
  await expect(view.getByText("링크 공유 중")).toBeVisible();
  await expect(view.getByRole("button", { name: "링크 복사" })).toBeVisible();
  await expect(view.getByText("#힐링")).toBeVisible();
  await expect(view.getByText("문에 달린 종이 울린다.")).toBeVisible();
  await expect(view.getByText("어서 오세요. 오늘은 손님이 처음이네요.")).toBeVisible();
  await expect(view.getByText("우산을 털며 자리에 앉는다.")).toBeVisible();

  // 다른 사용자: 링크로 표시용 정보만 본다(수정 버튼 없음, 세계관 등은 안 보임)
  const other = await browser.newContext({ baseURL });
  const otherPage = await other.newPage();
  await signUp(otherPage, other, baseURL!, "독자");
  await otherPage.goto(storyUrl);
  const otherView = shown(otherPage);
  await expect(otherView.getByRole("heading", { name: "비 오는 날의 찻집" })).toBeVisible();
  await expect(otherView.getByText("만든 사람 작가")).toBeVisible();
  await expect(otherView.getByText("리아", { exact: true }).first()).toBeVisible();
  await expect(otherPage.getByRole("link", { name: "수정" })).toHaveCount(0);
  // 링크 공유 작품으로 남이 대화를 시작하는 것은 아직 막혀 있다(M1-4 결정)
  await expect(
    otherView.getByText("링크로 받은 작품으로 대화하는 기능은 아직 준비 중이에요."),
  ).toBeVisible();
  await expect(otherPage.getByRole("button", { name: "대화 시작" })).toHaveCount(0);
  await expect(otherView.getByText("현대 서울의 골목")).toHaveCount(0);

  // 주인이 비공개로 바꾸면 남은 볼 수 없다. 수정 화면에 저장된 값이 들어 있다
  await page.getByRole("link", { name: "수정" }).click();
  await expect(page).toHaveURL(/\/edit$/);
  const edit = shown(page);
  await expect(edit.getByRole("textbox", { name: "시작 상황" })).toHaveValue(
    "퇴근길 비를 피해 들어왔다",
  );
  await expect(edit.getByRole("textbox", { name: "태그" })).toHaveValue("일상, 힐링");
  await expect(edit.getByRole("textbox", { name: "나와 리아의 관계" })).toHaveValue(
    "처음 만난 손님과 주인",
  );
  await expect(edit.getByRole("textbox", { name: "3번째 줄 내용" })).toHaveValue(
    "우산을 털며 자리에 앉는다.",
  );
  await edit.getByRole("radio", { name: /비공개/ }).check();
  await edit.getByRole("textbox", { name: "제목" }).fill("비 오는 날의 찻집 2");
  await page.getByRole("button", { name: "저장" }).click();
  await expect(shown(page).getByRole("heading", { name: "비 오는 날의 찻집 2" })).toBeVisible();
  await expect(shown(page).getByText("비공개 작품이에요.", { exact: false })).toBeVisible();

  await otherPage.reload();
  await expect(otherPage.getByRole("heading", { name: "작품을 찾을 수 없어요" })).toBeVisible();
  await other.close();

  // 목록에 보이고, 지우면 사라진다
  await page.goto("/stories");
  await expect(shown(page).getByText("비 오는 날의 찻집 2")).toBeVisible();
  await expect(shown(page).getByText("리아 등장", { exact: false })).toBeVisible();
  await shown(page).getByText("비 오는 날의 찻집 2").click();
  await page.getByRole("link", { name: "수정" }).click();
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: "지우기", exact: true }).click();
  await expect(page).toHaveURL(/\/stories$/);
  await expect(shown(page).getByText("아직 만든 작품이 없어요.")).toBeVisible();
});
