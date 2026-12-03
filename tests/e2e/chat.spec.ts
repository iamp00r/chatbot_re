import { randomUUID } from "node:crypto";

import { devices, expect, test, type BrowserContext, type Page } from "@playwright/test";

import { items, openMenu, shown, transcript } from "./support/chat";
import { seedRoom } from "./support/seed";
import { FAKE_SUPABASE_URL } from "./support/session";

/**
 * M1-5 스트리밍 답변. LLM은 가짜 모델(E2E_FAKE_LLM=1, src/lib/llm/fake.ts)이
 * 사용자 말을 받아 `*고개를 끄덕인다.* "…"라고 하셨죠? …`로 답하고, "길게"가 있으면 천천히 길게 답한다.
 */

/**
 * 채팅방 하나를 준비한다. 만드는 흐름(온보딩·캐릭터·작품·대화 시작 화면)은 다른 spec이 검사하므로,
 * 여기서는 가짜 Supabase에 바로 넣고 방으로 간다(support/seed.ts — CI 시간 #67).
 * 데이터는 예전 화면 준비와 같다: 닉네임 "손님", 캐릭터 "리아", 작품 "비 오는 찻집"(인트로 2줄).
 */
async function startRoom(
  page: Page,
  context: BrowserContext,
  baseURL: string,
  options: { userId?: string; personaWithPhoto?: boolean } = {},
) {
  await seedRoom(page, context, baseURL, options);
}

test("메시지를 보내면 답이 흘러나오고, 새로고침해도 남는다", async ({ page, context, baseURL }) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  await expect(items(page)).toHaveCount(2);

  const input = room.getByRole("textbox", { name: "메시지" });
  await input.fill("유자차 한 잔 주세요.");
  await input.press("Enter");
  await expect(input).toHaveValue("");

  // *고개를 끄덕인다.*는 지문(이탤릭)으로 그려져 별표가 보이지 않는다(M1-6)
  const expected = [
    "문에 달린 종이 울린다.",
    "리아어서 오세요.",
    "손님유자차 한 잔 주세요.",
    '리아고개를 끄덕인다. "유자차 한 잔 주세요."라고 하셨죠? 천천히 말씀해 주세요.',
  ];
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  await expect.poll(() => transcript(page)).toEqual(expected);
  // 마지막 답의 도구 줄은 늘 보인다(M1-7·M1-8)
  await expect(items(page).last().getByRole("toolbar", { name: "메시지 도구" })).toBeVisible();

  // 새로고침해도 내 메시지와 답장이 그대로
  await page.reload();
  await expect(items(page)).toHaveCount(4);
  await expect.poll(() => transcript(page)).toEqual(expected);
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

  // 서버가 중단 시점까지의 글을 저장했다. 중단을 누른 순간 이미 오고 있던 조각이 있으면 서버는 그것까지
  // 저장하므로(화면보다 몇 글자 더), 화면은 잠시 뒤 저장된 글로 맞춘다(use-room-stream syncStopped).
  // 그래서 "중단 순간의 화면"이 아니라 "저장된 글"을 기준으로: 화면 글로 시작하고, 화면이 그 글로 맞춰지고,
  // 새로고침해도 같다. (예전에는 중단 순간의 화면과 바로 비교해 가끔 실패했다 — #67)
  const other = await context.newPage();
  let saved = "";
  await expect
    .poll(
      async () => {
        await other.goto(page.url());
        const row = shown(other).getByRole("list", { name: "대화" }).getByRole("listitem").last();
        saved = (await row.locator("p").innerText()).trim();
        return saved.startsWith(partial);
      },
      { timeout: 10_000 },
    )
    .toBe(true);
  await other.close();
  expect(saved.length).toBeLessThan(200);

  await expect(last.locator("p")).toHaveText(saved);
  await expect(last).toContainText("중단됨");
  await page.reload();
  await expect(
    shown(page).getByRole("list", { name: "대화" }).getByRole("listitem").last().locator("p"),
  ).toHaveText(saved);
});

test("서술 형식: 지문·볼드·구분선·목록·인용만 서식, 링크·HTML·제목은 글자 그대로", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  await room.getByRole("textbox", { name: "메시지" }).fill("서식 보여 주세요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();

  // 대화 목록의 직접 자식만(메시지 안의 목록 항목과 섞이지 않게)
  const reply = room.getByRole("list", { name: "대화" }).locator(":scope > li").last();
  await expect(reply.locator("em").first()).toHaveText("찻잔을 내려놓는다.");
  await expect(reply.locator("em").first()).toHaveClass(/text-muted-foreground/);
  await expect(reply.locator("strong")).toHaveText("추천");
  await expect(reply.locator("hr")).toHaveCount(1);
  await expect(reply.locator("ul > li")).toHaveText(["유자차", "생강차"]);
  await expect(reply.locator("ol > li")).toHaveText(["따뜻하게"]);
  await expect(reply.locator("blockquote")).toHaveText("비가 그치면 문을 닫아요.");
  // 허용하지 않은 문법은 요소가 되지 않고 글자로 보인다
  await expect(reply.locator("a, img, b, h1")).toHaveCount(0);
  await expect(reply).toContainText(
    "# 제목 아님 [링크](https://example.com) <b>굵게 아님</b> ![그림](https://example.com/x.png)",
  );
});

test("메시지 옆 아바타: 캐릭터는 사진이 없으면 첫 글자, 나는 페르소나 사진", async ({
  page,
  context,
  baseURL,
}) => {
  const userId = randomUUID();
  await startRoom(page, context, baseURL!, { userId, personaWithPhoto: true });
  const room = shown(page);
  await expect(room.getByText("나: 하윤")).toBeVisible();
  await room.getByRole("textbox", { name: "메시지" }).fill("안녕하세요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();

  const items = room.getByRole("list", { name: "대화" }).locator(":scope > li");
  await expect(items).toHaveCount(4);
  // 인트로 내레이션은 아바타 없음
  await expect(items.nth(0).getByTestId("chat-avatar")).toHaveCount(0);
  // 캐릭터(사진 없음): 이름 첫 글자
  await expect(items.nth(1).getByTestId("chat-avatar")).toHaveAttribute("data-initial", "리");
  // 나: 페르소나 사진(우리 저장소 주소)
  await expect(items.nth(2).getByTestId("chat-avatar").locator("img")).toHaveAttribute(
    "src",
    new RegExp(`^${FAKE_SUPABASE_URL}/storage/v1/object/public/avatars/${userId}/`),
  );
  await expect(items.nth(3).getByTestId("chat-avatar")).toHaveAttribute("data-initial", "리");
});

test("다시 생성·후보 넘기기: 마지막 답에서만, 고른 답이 저장된다", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const items = () => shown(page).getByRole("list", { name: "대화" }).locator(":scope > li");
  const regen = () => shown(page).getByRole("button", { name: "다시 생성" });
  const counter = () => shown(page).getByLabel("답 번호");

  // 인트로 인사는 다시 만들지 않는다
  await expect(items()).toHaveCount(2);
  await expect(regen()).toHaveCount(0);

  await room.getByRole("textbox", { name: "메시지" }).fill("다시 해 볼게요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  await expect(regen()).toBeEnabled();
  await expect(counter()).toHaveCount(0); // 후보가 하나면 넘기기는 없다
  const first = (await items().last().locator("p").first().innerText()).trim();
  expect(first).toMatch(/번째예요/);

  // 다시 생성 → 같은 자리에 새 답, 2/2
  await regen().click();
  await expect(counter()).toHaveText("2 / 2");
  await expect(regen()).toBeEnabled();
  const second = (await items().last().locator("p").first().innerText()).trim();
  expect(second).toMatch(/번째예요/);
  expect(second).not.toBe(first);
  await expect(items()).toHaveCount(4); // 메시지가 늘지 않는다

  // 이전 답으로 → 새로고침해도 고른 답
  await shown(page).getByRole("button", { name: "이전 답" }).click();
  await expect(counter()).toHaveText("1 / 2");
  await expect(items().last()).toContainText(first);
  await expect
    .poll(
      async () => {
        await page.reload();
        return (await items().last().locator("p").first().innerText()).trim();
      },
      { timeout: 10_000 },
    )
    .toBe(first);
  await expect(counter()).toHaveText("1 / 2");
  await expect(shown(page).getByRole("button", { name: "이전 답" })).toBeDisabled();

  // 다음 말을 보내면 앞 답에는 넘기기·다시 생성이 없다(마지막 답에서만)
  await room.getByRole("textbox", { name: "메시지" }).fill("고마워요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  await expect(items()).toHaveCount(6);
  await expect(items().nth(3).getByRole("button", { name: "다시 생성" })).toHaveCount(0);
  await expect(items().nth(3)).toContainText(first);
  await expect(regen()).toHaveCount(1);
});

test("상태창: 답 말풍선 위에 시각·장소·기분·속마음, 다시 생성한 후보마다 따로, ⋮에서 숨긴다", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const last = () => room.getByRole("list", { name: "대화" }).locator(":scope > li").last();
  const state = () => last().getByTestId("reply-state");

  // 인트로 인사는 모델이 쓴 답이 아니라 상태창이 없다
  await expect(state()).toHaveCount(0);

  await room.getByRole("textbox", { name: "메시지" }).fill("비가 오네요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  await expect(state()).toContainText("장소 찻집 창가");
  await expect(state()).toContainText("기분 차분함");
  await expect(state()).toContainText("속마음 비가 그치기 전에");
  // 상태 블록은 본문에서 떨어져 나간다
  await expect(last().locator("[data-message-body]")).not.toContainText("<상태>");
  await expect(last().locator("[data-message-body]")).not.toContainText("시각:");

  // 다시 생성 → 새 후보는 새 상태, 이전 답으로 가면 그 답의 상태
  await room.getByRole("textbox", { name: "메시지" }).fill("다시 해 볼게요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  const firstMood = (await state().innerText()).match(/(\d+)번째 고민/)?.[1];
  expect(firstMood).toBeTruthy();
  await room.getByRole("button", { name: "다시 생성" }).click();
  await expect(room.getByLabel("답 번호")).toHaveText("2 / 2");
  await expect(state()).toContainText("번째 고민");
  await expect(state()).not.toContainText(`${firstMood}번째 고민`);
  await room.getByRole("button", { name: "이전 답" }).click();
  await expect(state()).toContainText(`${firstMood}번째 고민`);
  // 새로고침해도 고른 답의 상태(DB에 답마다 저장)
  await expect
    .poll(
      async () => {
        await page.reload();
        return (await state().innerText()).includes(`${firstMood}번째 고민`);
      },
      { timeout: 10_000 },
    )
    .toBe(true);

  // ⋮ → 상태창 숨기기 → 사라지고, 새로고침해도 숨김, 다시 보이기
  await room.getByRole("button", { name: /채팅방 메뉴$/ }).click();
  await page.getByRole("menuitem", { name: "상태창 숨기기" }).click();
  await expect(room.getByTestId("reply-state")).toHaveCount(0);
  await page.reload();
  await expect(shown(page).getByRole("list", { name: "대화" })).toBeVisible();
  await expect(shown(page).getByTestId("reply-state")).toHaveCount(0);
  await shown(page)
    .getByRole("button", { name: /채팅방 메뉴$/ })
    .click();
  await page.getByRole("menuitem", { name: "상태창 보이기" }).click();
  await expect(shown(page).getByTestId("reply-state").first()).toBeVisible();
});

test("프롬프트 보기: 캐릭터 답에서 보낸 프롬프트 전체와 토큰·지연을 본다", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const dialog = page.getByRole("dialog", { name: "프롬프트 보기" });

  // 인트로 인사(모델이 만든 답이 아님)에는 없다
  await expect(items(page).last().getByRole("button", { name: "프롬프트" })).toHaveCount(0);

  await room.getByRole("textbox", { name: "메시지" }).fill("비가 많이 오네요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();

  // 마지막 답: 도구 줄의 "프롬프트". 답 직후엔 기록이 저장 중일 수 있어 "다시 불러오기"로 다시 읽는다
  await items(page).last().getByRole("button", { name: "프롬프트" }).click();
  await expect(dialog).toBeVisible();
  await expect(async () => {
    const retry = dialog.getByRole("button", { name: "다시 불러오기" });
    if (await retry.isVisible()) await retry.click();
    await expect(dialog.getByText("fake:e2e")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });

  const prompt = dialog.getByRole("list", { name: "보낸 프롬프트" });
  // 시스템 지시문에 캐릭터 설정·예시 대화, 마지막 user 턴에 내가 한 말
  await expect(prompt.getByRole("listitem", { name: /^system/ })).toContainText("리아");
  await expect(prompt.getByRole("listitem", { name: /^system/ })).toContainText(
    "오늘은 유자차가 좋아요.",
  );
  await expect(prompt.getByRole("listitem", { name: /^user/ }).last()).toContainText(
    "비가 많이 오네요.",
  );
  const stats = dialog.getByRole("definition");
  await expect(dialog.getByLabel("토큰과 지연")).toContainText("입력 토큰100");
  await expect(dialog.getByLabel("토큰과 지연")).toContainText("다 씀 (stop)");
  await expect(stats.nth(2)).toHaveText(/\d+(ms|초)/); // 첫 토큰
  await page.keyboard.press("Escape");
  await expect(dialog).toHaveCount(0);

  // 다음 말을 보내면 앞 답은 ⋮ 메뉴에서. 내 메시지·인트로 메뉴에는 없다
  await room.getByRole("textbox", { name: "메시지" }).fill("우산이 없어요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  await expect(items(page)).toHaveCount(6);

  let menu = await openMenu(page, 1); // 인트로 인사
  await expect(menu.getByRole("menuitem", { name: "프롬프트 보기" })).toHaveCount(0);
  await page.keyboard.press("Escape");
  menu = await openMenu(page, 2); // 내 메시지
  await expect(menu.getByRole("menuitem", { name: "프롬프트 보기" })).toHaveCount(0);
  await page.keyboard.press("Escape");

  menu = await openMenu(page, 3);
  await menu.getByRole("menuitem", { name: "프롬프트 보기" }).click();
  await expect(dialog.getByText("fake:e2e")).toBeVisible();
  await expect(
    dialog
      .getByRole("list", { name: "보낸 프롬프트" })
      .getByRole("listitem", { name: /^user/ })
      .last(),
  ).toContainText("비가 많이 오네요.");
  await dialog.getByRole("button", { name: "닫기" }).click();
  await expect(dialog).toHaveCount(0);

  // 닫은 뒤에도 화면을 그대로 쓸 수 있다(메뉴에서 연 대화 상자가 클릭을 막지 않음)
  await room.getByRole("textbox", { name: "메시지" }).fill("고마워요.");
  await expect(room.getByRole("textbox", { name: "메시지" })).toHaveValue("고마워요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(items(page)).toHaveCount(8);
});

test("로그인하지 않으면 후보 고르기 API는 401", async ({ request }) => {
  const res = await request.post(`/api/rooms/${randomUUID()}/messages/3/select`, {
    data: { variant: 0 },
  });
  expect(res.status()).toBe(401);
});

test("메시지 수정: 마지막 답은 도구 줄, 위의 메시지는 ⋮ 메뉴로 고친다(고친 표시는 없음)", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  await room.getByRole("textbox", { name: "메시지" }).fill("유자차 주세요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();

  // 마지막이 아닌 메시지에는 도구 줄이 없고, 말풍선 옆 ⋮ 메뉴가 있다
  await expect(items(page).nth(2).getByRole("toolbar")).toHaveCount(0);
  // 방금 보낸 내 메시지를 바로 고친다(data-meta로 받은 DB id)
  await (await openMenu(page, 2)).getByRole("menuitem", { name: "수정" }).click();
  const box = room.getByRole("textbox", { name: "메시지 고치기" });
  await expect(box).toHaveValue("유자차 주세요.");
  await box.fill("  레몬차 주세요.  ");
  await room.getByRole("button", { name: "저장" }).click();
  await expect(box).toHaveCount(0);
  await expect(items(page).nth(2).locator("[data-message-body]")).toHaveText("레몬차 주세요.");

  // 마지막 AI 답은 도구 줄의 수정. 빈 글은 저장할 수 없고, Esc는 취소
  const last = items(page).nth(3);
  await last.getByRole("button", { name: "수정" }).click();
  await box.fill("   ");
  await expect(room.getByRole("button", { name: "저장" })).toBeDisabled();
  await box.press("Escape");
  await expect(box).toHaveCount(0);

  await last.getByRole("button", { name: "수정" }).click();
  await box.fill("*찻잔을 내민다.* 레몬차 나왔어요.");
  await box.press("Control+Enter");
  await expect(box).toHaveCount(0);
  await expect(last.locator("em")).toHaveText("찻잔을 내민다.");

  // 새로고침해도 고친 내용. "수정됨" 같은 표시는 없다
  await page.reload();
  await expect
    .poll(() => transcript(page))
    .toEqual([
      "문에 달린 종이 울린다.",
      "리아어서 오세요.",
      "손님레몬차 주세요.",
      "리아찻잔을 내민다. 레몬차 나왔어요.",
    ]);
  await expect(room.getByText("수정됨")).toHaveCount(0);
});

test("메시지 삭제: 지금 보이는 답 하나만 지우고, 10개를 다 써도 지우면 다시 생성할 수 있다", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const counter = () => room.getByLabel("답 번호");
  const regen = () => room.getByRole("button", { name: "다시 생성" });
  const body = (i: number) => items(page).nth(i).locator("[data-message-body]");
  await room.getByRole("textbox", { name: "메시지" }).fill("다시 하나");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();

  // 10개까지 만들면 다시 생성이 꺼진다
  for (let n = 2; n <= 10; n++) {
    await expect(regen()).toBeEnabled();
    await regen().click();
    await expect(counter()).toHaveText(`${n} / ${n}`);
  }
  await expect(regen()).toBeDisabled();

  // 9번째로 넘겨서 지운다 → 그 답만 빠지고 바로 앞(8번째)이 보인다. 메시지 수는 그대로
  await room.getByRole("button", { name: "이전 답" }).click();
  await room.getByRole("button", { name: "이전 답" }).click();
  await expect(counter()).toHaveText("8 / 10");
  const eighth = (await body(3).innerText()).trim();
  await room.getByRole("button", { name: "다음 답" }).click();
  await expect(counter()).toHaveText("9 / 10");
  const ninth = (await body(3).innerText()).trim();
  page.once("dialog", (d) => {
    expect(d.message()).toContain("다른 답은 남아요");
    void d.accept();
  });
  await items(page).last().getByRole("button", { name: "삭제" }).click();
  await expect(counter()).toHaveText("8 / 9");
  await expect(body(3)).toHaveText(eighth);
  await expect(items(page)).toHaveCount(4);

  // 하나를 지웠으니 다시 생성할 수 있다
  await expect(regen()).toBeEnabled();
  await regen().click();
  await expect(counter()).toHaveText("10 / 10");
  // 받는 중에도 번호는 10/10이다 — 다 받을 때까지(버튼이 다시 켜질 때까지) 기다린다
  await expect(room.getByRole("button", { name: "이전 답" })).toBeEnabled();
  await expect(body(3)).toContainText("번째예요");
  await expect(body(3)).not.toHaveText(ninth);

  // 새로고침해도 지운 답은 없다(10개, 고른 것은 새 답)
  await expect
    .poll(
      async () => {
        await page.reload();
        return counter().innerText();
      },
      { timeout: 10_000 },
    )
    .toBe("10 / 10");

  // 위의 메시지(인트로 내레이션)는 ⋮ 메뉴로 지운다. 후보가 없으면 그 메시지가 빠진다
  page.once("dialog", (d) => void d.accept());
  await (await openMenu(page, 0)).getByRole("menuitem", { name: "삭제" }).click();
  await expect(items(page)).toHaveCount(3);
  await page.reload();
  await expect(items(page)).toHaveCount(3);
  await expect
    .poll(async () => (await transcript(page)).slice(0, 2))
    .toEqual(["리아어서 오세요.", "손님다시 하나"]);
});

test("여기로 되감기: 그 메시지 뒤가 사라지고, 그 지점부터 다시 이어 간다", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const say = async (text: string) => {
    await room.getByRole("textbox", { name: "메시지" }).fill(text);
    await room.getByRole("button", { name: "보내기" }).click();
    await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  };
  await say("다시 하나");
  await say("다시 둘");
  await expect(items(page)).toHaveCount(6);
  const firstReply = (await items(page).nth(3).locator("[data-message-body]").innerText()).trim();

  // 마지막 메시지에는 ⋮ 메뉴가 없다(되감을 것이 없다)
  await expect(items(page).last().getByRole("button", { name: /메뉴$/ })).toHaveCount(0);

  // 첫 답(4번째)으로 되감기: 확인 창에 사라질 수(2개). 취소하면 그대로
  page.once("dialog", (d) => {
    expect(d.message()).toContain("메시지 2개가 사라져요");
    void d.dismiss();
  });
  await (await openMenu(page, 3)).getByRole("menuitem", { name: "여기로 되감기" }).click();
  await expect(items(page)).toHaveCount(6);

  page.once("dialog", (d) => void d.accept());
  await (await openMenu(page, 3)).getByRole("menuitem", { name: "여기로 되감기" }).click();
  await expect(items(page)).toHaveCount(4);
  // 되감은 지점의 답이 마지막이 되어 다시 생성·도구 줄이 생긴다
  await expect(items(page).last().getByRole("button", { name: "다시 생성" })).toBeVisible();

  // 새로고침해도 되감긴 상태, 그 지점부터 이어서 말할 수 있다
  await page.reload();
  await expect(items(page)).toHaveCount(4);
  await say("셋째로 이어서");
  await expect(items(page)).toHaveCount(6);
  await expect
    .poll(async () => (await transcript(page)).slice(2, 5))
    .toEqual(["손님다시 하나", "리아" + firstReply, "손님셋째로 이어서"]);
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

test("AI 생성 표시: 대화를 시작하면 맨 앞에 보이고, 스크롤하면 함께 올라가 사라진다", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const notice = shown(page).getByRole("note", { name: "AI 생성 안내" });
  await expect(notice).toBeInViewport();
  await expect(notice).toHaveText("AI가 만든 대화예요. 실제 인물·사실과 다를 수 있어요");

  // 화면을 낮게 하고 두 번 말해 스크롤이 생기게 한 뒤 맨 아래로 → 안내는 따라오지 않는다(몰입, M1-12 검수)
  await page.setViewportSize({ width: 1280, height: 420 });
  const input = shown(page).getByRole("textbox", { name: "메시지" });
  for (const text of ["유자차 한 잔 주세요.", "창가 자리 비어 있나요?"]) {
    await input.fill(text);
    await input.press("Enter");
    await expect(shown(page).getByText(`"${text}"라고 하셨죠?`)).toBeVisible();
    // 답이 다 끝나 "보내기"가 돌아온 뒤에 다음 말을 보낸다
    await expect(shown(page).getByRole("button", { name: "보내기" })).toBeVisible();
  }
  await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
  await expect.poll(() => page.evaluate(() => window.scrollY)).toBeGreaterThan(100);
  await expect(notice).not.toBeInViewport();

  // 맨 위로 올리면 다시 보인다
  await page.evaluate(() => window.scrollTo(0, 0));
  await expect(notice).toBeInViewport();
});

test("로그인하지 않으면 생성 API는 401", async ({ request }) => {
  const res = await request.post(`/api/rooms/${randomUUID()}/generate`, {
    data: { mode: "reply", userMessage: { content: "안녕" } },
  });
  expect(res.status()).toBe(401);
});

test.describe("휴대폰(터치)", () => {
  // defaultBrowserType은 describe 안에서 바꿀 수 없으므로 화면·터치 설정만 가져온다(Pixel 5는 원래 chromium)
  const { viewport, userAgent, deviceScaleFactor, isMobile, hasTouch } = devices["Pixel 5"];
  test.use({ viewport, userAgent, deviceScaleFactor, isMobile, hasTouch });

  test("위의 메시지는 ⋮ 메뉴를 탭해 수정, 마지막 답은 도구 줄을 탭해 수정", async ({
    page,
    context,
    baseURL,
  }) => {
    await startRoom(page, context, baseURL!);
    const room = shown(page);
    await room.getByRole("textbox", { name: "메시지" }).fill("유자차 주세요.");
    await room.getByRole("button", { name: "보내기" }).tap();
    await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
    await expect(room.getByRole("button", { name: "다시 생성" })).toBeEnabled();

    // 위의 메시지: 말풍선 옆 ⋮ 를 탭 → 메뉴 → 수정
    await expect(items(page).nth(1).getByRole("toolbar")).toHaveCount(0);
    await items(page).nth(1).getByRole("button", { name: /메뉴$/ }).tap();
    await page.getByRole("menuitem", { name: "수정" }).tap();
    await expect(room.getByRole("textbox", { name: "메시지 고치기" })).toHaveValue("어서 오세요.");
    await room.getByRole("button", { name: "취소" }).tap();

    // 마지막 답: 도구 줄이 늘 보이고 아이콘 버튼을 탭해 고친다
    await items(page).last().getByRole("button", { name: "수정" }).tap();
    await expect(room.getByRole("textbox", { name: "메시지 고치기" })).toBeVisible();
  });
});

test("답할 모델: 새 방은 기본(Gemini), ⋮에서 Sonnet으로 바꾸면 다음 답·다시 생성부터 그 모델, 새로고침해도 유지", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const label = room.getByTestId("room-chat-model");
  const dialog = page.getByRole("dialog", { name: "프롬프트 보기" });
  const send = async (text: string) => {
    await room.getByRole("textbox", { name: "메시지" }).fill(text);
    await room.getByRole("button", { name: "보내기" }).click();
    await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  };
  // 마지막 답의 프롬프트 검사기에 남은 모델 이름(가짜 모델은 고른 모델을 `fake:e2e@…`로 남긴다)
  const lastModel = async (expected: string | RegExp) => {
    await items(page).last().getByRole("button", { name: "프롬프트" }).click();
    await expect(async () => {
      const retry = dialog.getByRole("button", { name: "다시 불러오기" });
      if (await retry.isVisible()) await retry.click();
      await expect(dialog.getByText(expected)).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
  };
  const pick = async (name: string) => {
    await room.getByRole("button", { name: "비 오는 찻집 채팅방 메뉴" }).click();
    const item = page.getByRole("menuitemradio", { name: new RegExp(name) });
    await item.click();
  };

  // 새 방: 기본 모델(방에 고른 값 없음 → 로그에도 기본 경로)
  await expect(label).toHaveText("모델: Gemini 3.5 Flash");
  await room.getByRole("button", { name: "비 오는 찻집 채팅방 메뉴" }).click();
  await expect(page.getByRole("menuitemradio", { name: /Gemini 3\.5 Flash/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");
  await send("안녕하세요.");
  await lastModel(/^fake:e2e · /);

  // 대화 도중 Sonnet으로 → 머리 표시가 바뀌고, 다음 답부터 Sonnet
  await pick("Claude Sonnet 5.5");
  await expect(label).toHaveText("모델: Claude Sonnet 5.5");
  await send("비가 오네요.");
  await lastModel(/^fake:e2e@anthropic:claude-sonnet-5-5 · /);

  // 새로고침해도 유지, 메뉴에도 Sonnet이 골라져 있다
  await page.reload();
  await expect(label).toHaveText("모델: Claude Sonnet 5.5");
  await room.getByRole("button", { name: "비 오는 찻집 채팅방 메뉴" }).click();
  await expect(page.getByRole("menuitemradio", { name: /Claude Sonnet 5\.5/ })).toHaveAttribute(
    "aria-checked",
    "true",
  );
  await page.keyboard.press("Escape");

  // Gemini로 돌리고 다시 생성 → 같은 자리의 새 후보는 Gemini가 만든다
  await pick("Gemini 3.5 Flash");
  await expect(label).toHaveText("모델: Gemini 3.5 Flash");
  await room.getByRole("button", { name: "다시 생성" }).click();
  await expect(room.getByLabel("답 번호")).toHaveText("2 / 2");
  await expect(room.getByRole("button", { name: "다시 생성" })).toBeEnabled();
  await lastModel(/^fake:e2e@google:gemini-3.5-flash · /);
});

test("내 취향: OOC 부탁·고친 답이 기록되고, 잡힌 길이가 다음 답의 프롬프트에 들어가며, 끄고 지울 수 있다", async ({
  page,
  context,
  baseURL,
}) => {
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const roomUrl = page.url();

  // 길이 부탁(OOC)과 고친 답
  await room.getByRole("textbox", { name: "메시지" }).fill("유자차 주세요. <답을 짧게 해 줘>");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  // 그 턴의 답부터 바로 반영(800 × 0.75). 검수에서 한 턴 늦게 반영되던 문제의 회귀 테스트
  const dialog = page.getByRole("dialog", { name: "프롬프트 보기" });
  const lastUserTurn = () =>
    dialog
      .getByRole("list", { name: "보낸 프롬프트" })
      .getByRole("listitem", { name: /^user/ })
      .last();
  const openPrompt = async () => {
    await items(page).last().getByRole("button", { name: "프롬프트" }).click();
    await expect(async () => {
      const retry = dialog.getByRole("button", { name: "다시 불러오기" });
      if (await retry.isVisible()) await retry.click();
      await expect(dialog.getByText("fake:e2e")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
  };
  await openPrompt();
  await expect(lastUserTurn()).toContainText("공백 포함 600자 안팎");
  await page.keyboard.press("Escape");
  await items(page).last().getByRole("button", { name: "수정" }).click();
  const box = room.getByRole("textbox", { name: "메시지 고치기" });
  await box.fill("*찻잔을 내민다.* 여기요.");
  await room.getByRole("button", { name: "저장" }).click();
  await expect(box).toHaveCount(0);

  // 내 취향: 길이가 기본(800자)에서 옮겨 갔고, 기록이 보인다
  await page.goto("/preferences");
  const prefs = shown(page);
  await expect(prefs.getByTestId("pref-state")).toHaveText("켜짐");
  const length = (await prefs.getByTestId("pref-length").innerText()).trim();
  expect(length).toMatch(/^\d[\d,]*자 안팎$/);
  expect(length).not.toBe("800자 안팎");
  const list = prefs.getByTestId("feedback-list");
  await expect(list).toContainText("OOC 요청");
  await expect(list).toContainText("<답을 짧게 해 줘>");
  await expect(list).toContainText("고친 메시지");
  // 고친 답은 원문이 남는다
  await list.getByText("원문과 고친 글 보기").click();
  await expect(list).toContainText("*찻잔을 내민다.* 여기요.");

  // 다음 답의 프롬프트(넛지)에 그 길이가 들어간다
  await page.goto(roomUrl);
  await room.getByRole("textbox", { name: "메시지" }).fill("고마워요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  await openPrompt();
  await expect(lastUserTurn()).toContainText(`공백 포함 ${length}`);
  await page.keyboard.press("Escape");

  // 끄기 → 새로고침해도 꺼짐
  await page.goto("/preferences");
  await prefs.getByRole("button", { name: "끄기" }).click();
  await expect(prefs.getByTestId("pref-state")).toHaveText("꺼짐");
  await page.reload();
  await expect(prefs.getByTestId("pref-state")).toHaveText("꺼짐");

  // 기록 지우기(확인 창) → 기본값으로
  await prefs.getByRole("button", { name: "기록 지우기" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "지우기" }).click();
  await expect(prefs.getByText("아직 기록이 없어요")).toBeVisible();
  await expect(prefs.getByTestId("pref-length")).toHaveText("800자 안팎");
});

test("다시 생성 탐색: 후보는 길이·전개·대사 비율을 무작위로 바꾸고, '진행' 후보를 계속 고르면 그 방의 첫 답에 반영된다", async ({
  page,
  context,
  baseURL,
}) => {
  // E2E 가짜 모델에서는 후보 난수가 (자리, 후보 번호)로만 정해져 실행마다 같은 후보가 나온다(generate route)
  test.setTimeout(120_000);
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const regen = () => room.getByRole("button", { name: "다시 생성" });
  const dialog = page.getByRole("dialog", { name: "프롬프트 보기" });
  const ADVANCE = "이번 답은 이야기를 한 걸음 진행시킨다";
  const nudgeText = async () => {
    await items(page).last().getByRole("button", { name: "프롬프트" }).click();
    await expect(async () => {
      const retry = dialog.getByRole("button", { name: "다시 불러오기" });
      if (await retry.isVisible()) await retry.click();
      await expect(dialog.getByText("fake:e2e")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    const text = await dialog
      .getByRole("list", { name: "보낸 프롬프트" })
      .getByRole("listitem", { name: /^user/ })
      .last()
      .innerText();
    await page.keyboard.press("Escape");
    return text;
  };
  const send = async (text: string) => {
    await room.getByRole("textbox", { name: "메시지" }).fill(text);
    await room.getByRole("button", { name: "보내기" }).click();
    await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  };
  /** '진행' 후보가 나올 때까지 다시 생성(최대 9번). 나온 후보를 띄워 둔 채로 둔다 */
  const regenerateUntilAdvance = async () => {
    const counter = room.getByLabel("답 번호");
    let n = (await counter.count()) ? Number((await counter.innerText()).split("/")[1]) : 1;
    while (n < 10) {
      await regen().click();
      n += 1;
      await expect(counter).toHaveText(`${n} / ${n}`);
      if ((await nudgeText()).includes(ADVANCE)) return;
    }
    throw new Error("'진행' 후보가 나오지 않음");
  };

  await send("유자차 주세요.");
  const first = await nudgeText();
  expect(first).toContain("공백 포함 800자 안팎");
  expect(first).not.toContain(ADVANCE);

  // 후보는 첫 답과 넛지가 다르다(길이·전개·대사 비율 중 하나 이상)
  await regen().click();
  await expect(room.getByLabel("답 번호")).toHaveText("2 / 2");
  expect(await nudgeText()).not.toBe(first);

  // '진행' 후보를 골라 이어 가기를 반복하면 그 방의 첫 답 넛지에 '진행'이 들어간다
  let applied = false;
  for (let round = 0; round < 5 && !applied; round++) {
    await regenerateUntilAdvance();
    await send(`다음 이야기 ${round + 1}`);
    applied = (await nudgeText()).includes(ADVANCE);
  }
  expect(applied).toBe(true);

  const roomUrl = page.url();
  await page.goto("/preferences");
  const prefs = shown(page);
  await expect(prefs.getByTestId("pref-room-style")).toContainText("전개 속도 한 걸음 진행");
  await expect(prefs.getByTestId("feedback-list")).toContainText("한 걸음 진행");

  // 다른 방의 첫 답에는 들어가지 않는다(전개는 방마다)
  await page.goto(roomUrl.replace(/\/rooms\/.*/, "/stories"));
  await shown(page)
    .getByRole("link", { name: /비 오는 찻집/ })
    .first()
    .click();
  await shown(page).getByRole("button", { name: "대화 시작" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  expect(page.url()).not.toBe(roomUrl);
  await send("안녕하세요.");
  expect(await nudgeText()).not.toContain(ADVANCE);
});

test("좋아요: 한 번 누르면 그 답의 전개가 그 방의 다음 첫 답에 바로 반영되고, 취소하면 돌아간다", async ({
  page,
  context,
  baseURL,
}) => {
  test.setTimeout(120_000);
  await startRoom(page, context, baseURL!);
  const room = shown(page);
  const dialog = page.getByRole("dialog", { name: "프롬프트 보기" });
  const ADVANCE = "이번 답은 이야기를 한 걸음 진행시킨다";
  const nudgeText = async () => {
    await items(page).last().getByRole("button", { name: "프롬프트" }).click();
    await expect(async () => {
      const retry = dialog.getByRole("button", { name: "다시 불러오기" });
      if (await retry.isVisible()) await retry.click();
      await expect(dialog.getByText("fake:e2e")).toBeVisible({ timeout: 1000 });
    }).toPass({ timeout: 10_000 });
    const text = await dialog
      .getByRole("list", { name: "보낸 프롬프트" })
      .getByRole("listitem", { name: /^user/ })
      .last()
      .innerText();
    await page.keyboard.press("Escape");
    return text;
  };
  const send = async (text: string) => {
    await room.getByRole("textbox", { name: "메시지" }).fill(text);
    await room.getByRole("button", { name: "보내기" }).click();
    await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  };

  // 인트로 인사에는 좋아요가 없다
  await expect(items(page).last().getByRole("button", { name: "좋아요" })).toHaveCount(0);

  await send("유자차 주세요.");
  // '진행' 후보가 나올 때까지 다시 생성
  const counter = room.getByLabel("답 번호");
  let found = false;
  for (let n = 2; n <= 10 && !found; n++) {
    await room.getByRole("button", { name: "다시 생성" }).click();
    await expect(counter).toHaveText(`${n} / ${n}`);
    found = (await nudgeText()).includes(ADVANCE);
  }
  expect(found).toBe(true);

  // 좋아요 → 눌린 표시
  const like = items(page).last().getByRole("button", { name: "좋아요" });
  await like.click();
  await expect(like).toHaveAttribute("aria-pressed", "true");

  // 다음 첫 답에 바로 '진행'(좋아요 한 번)
  await send("고마워요.");
  expect(await nudgeText()).toContain(ADVANCE);

  // 새로고침해도 그 답은 좋아요한 답(위의 메시지라 ⋮ 아래 표시)
  await page.reload();
  const likedItem = items(page).nth(3);
  await expect(likedItem.getByRole("img", { name: "좋아요한 답" })).toBeVisible();

  // 내 취향 기록에 좋아요
  const roomUrl = page.url();
  await page.goto("/preferences");
  await expect(shown(page).getByTestId("feedback-list")).toContainText("좋아요");
  await expect(shown(page).getByTestId("feedback-list")).toContainText("한 걸음 진행");

  // ⋮ → 좋아요 취소 → 다음 첫 답에는 '진행'이 없다
  await page.goto(roomUrl);
  const menu = await openMenu(page, 3);
  await menu.getByRole("menuitem", { name: "좋아요 취소" }).click();
  await expect(items(page).nth(3).getByRole("img", { name: "좋아요한 답" })).toHaveCount(0);
  await send("다음 이야기");
  expect(await nudgeText()).not.toContain(ADVANCE);
});
