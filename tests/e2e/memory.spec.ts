import { expect, type Page, test } from "@playwright/test";

import { items, shown } from "./support/chat";
import { seedRoom } from "./support/seed";
import { FAKE_SUPABASE_URL } from "./support/session";

/**
 * 기억(M2 묶음 A~C1). E2E에는 추출 LLM·DB 함수가 없어 가짜 Supabase(fake-memory.mjs)가 모양만 흉내 낸다.
 * 규칙의 세부(되감기 무효화·제안 거둠 등)는 supabase/tests/*.test.sql이 검사한다.
 * 고정 기억·자동 추출은 /__e2e/memory_* 로 넣는다. 잠긴 항목은 자동 추출이 건드리지 않는다(제안도 없음 — 단위 테스트).
 */

async function e2e(kind: "fixture" | "graph" | "extract" | "big", body: Record<string, unknown>) {
  const res = await fetch(`${FAKE_SUPABASE_URL}/__e2e/memory_${kind}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  expect(res.ok).toBe(true);
}

async function openMemory(page: Page) {
  await shown(page)
    .getByRole("button", { name: /채팅방 메뉴$/ })
    .click();
  await page.getByRole("menuitem", { name: "기억 보기" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}\/memory$/);
  await expect(page.getByRole("heading", { name: /^기억 — / })).toBeVisible();
}

const tab = (page: Page, name: RegExp | string) =>
  page.getByRole("tablist", { name: "기억 종류" }).getByRole("tab", { name });

test("채팅 ⋮ → 기억 보기: 전용 페이지, 기본 인물(캐릭터·나)과 빈 기억 안내", async ({
  page,
  context,
  baseURL,
}) => {
  await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await openMemory(page);

  await expect(page.getByTestId("memory-status")).toContainText("아직 정리한 대화가 없어요");
  await expect(page.getByText("아직 뽑힌 기억이 없어요")).toBeVisible();

  await tab(page, /인물·장소 2/).click();
  const nodes = page.getByTestId("memory-nodes");
  await expect(nodes.getByText("리아")).toBeVisible();
  await expect(nodes.getByText("손님")).toBeVisible();

  await tab(page, /관계 0/).click();
  await expect(page.getByText("아직 정리된 관계가 없어요")).toBeVisible();

  await page.getByRole("link", { name: /대화로 돌아가기/ }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
});

/**
 * M2 묶음 B: 기억이 프롬프트에 들어가고(줄거리 + 기억 문단), 그 답의 프롬프트 대화 상자에 "이번 답에 쓰인 기억"이 보인다.
 */
test("이번 답에 쓰인 기억: 프롬프트 대화 상자에 기억·관계 목록, 프롬프트에 <기억>", async ({
  page,
  context,
  baseURL,
}) => {
  const { roomId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await e2e("fixture", { room_id: roomId });

  const room = shown(page);
  await room.getByRole("textbox", { name: "메시지" }).fill("고양이는 오늘 어디 있어요?");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();

  await items(page).last().getByRole("button", { name: "프롬프트" }).click();
  const dialog = page.getByRole("dialog", { name: "프롬프트 보기" });
  await expect(async () => {
    const retry = dialog.getByRole("button", { name: "다시 불러오기" });
    if (await retry.isVisible()) await retry.click();
    await expect(dialog.getByText("fake:e2e")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });

  const used = dialog.getByRole("region", { name: "이번 답에 쓰인 기억" });
  await expect(used).toContainText("기억 2개 · 관계 1개");
  await expect(used).toContainText("리아 → 손님: 단골 손님 (호감 +30)");
  // 고양이를 말했으니 고양이 기억이 먼저(점수순)
  await expect(used.getByRole("listitem").nth(1)).toContainText("찻집 고양이 이름은 모카다");
  await expect(used).toContainText("손님은 유자차를 좋아한다");

  const system = dialog.getByRole("list", { name: "보낸 프롬프트" }).getByRole("listitem", {
    name: /^system/,
  });
  await expect(system).toContainText("<줄거리>\n손님은 비 오는 날마다 찻집에 들렀다.");
  // 기억 블록은 문단 모양(검수 비교 결과)
  await expect(system).toContainText("리아가 알고 있는 것(리아의 관점):");
  await expect(system).not.toContainText("relationships:");
  // 이 답은 이름으로 뽑혔고 단서로 뽑힌 기억은 없다
  await expect(used.getByTestId("cue-hit")).toHaveCount(0);
  await page.keyboard.press("Escape");

  // 검색 단서(M2-17): 최근 말에 단서 '유자차'가 나오면 그 기억이 단서로 뽑혔다고 보인다(읽기 전용)
  await room.getByRole("textbox", { name: "메시지" }).fill("오늘은 유자차 한 잔 주세요.");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  await items(page).last().getByRole("button", { name: "프롬프트" }).click();
  await expect(async () => {
    const retry = dialog.getByRole("button", { name: "다시 불러오기" });
    if (await retry.isVisible()) await retry.click();
    await expect(dialog.getByTestId("cue-hit")).toBeVisible({ timeout: 1000 });
  }).toPass({ timeout: 10_000 });
  await expect(
    dialog
      .getByRole("listitem")
      .filter({ hasText: "손님은 유자차를 좋아한다" })
      .getByTestId("cue-hit"),
  ).toHaveText("단서 ‘유자차’로 뽑힘");
});

test("기억 보기 → 줄거리: 고치면 잠기고, 잠금을 풀 수 있다", async ({ page, context, baseURL }) => {
  await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await openMemory(page);
  await tab(page, "줄거리").click();
  const panel = page.getByTestId("memory-summary");
  await expect(panel).toContainText("아직 줄거리가 없어요");
  await expect(panel).toContainText("메시지 20개 더 쌓이면 다시 요약");

  await panel.getByRole("button", { name: "고치기" }).click();
  await panel
    .getByRole("textbox", { name: "줄거리" })
    .fill("손님과 리아는 비 오는 날 처음 만났다.");
  await expect(panel).toContainText(`${[..."손님과 리아는 비 오는 날 처음 만났다."].length} / 800`);
  await panel.getByRole("button", { name: "저장하고 잠그기" }).click();
  await expect(panel).toContainText("손님과 리아는 비 오는 날 처음 만났다.");
  await expect(panel).toContainText("직접 고쳐 잠김");

  await panel.getByRole("button", { name: /잠금 풀기/ }).click();
  await expect(panel).not.toContainText("직접 고쳐 잠김");
  await expect(panel).toContainText("손님과 리아는 비 오는 날 처음 만났다.");
});

/** M2-6: 표에서 고치기(→ 잠김)·추가·지우기·되살리기 */
test("기억 표: 고치면 잠기고, 추가·지우기·되살리기", async ({ page, context, baseURL }) => {
  const { roomId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await e2e("fixture", { room_id: roomId });
  await openMemory(page);
  const table = page.getByTestId("memory-table");
  await expect(tab(page, /기억 2/)).toBeVisible();

  // 고치기 → 잠김
  await table.getByRole("button", { name: "손님은 유자차를 좋아한다 고치기" }).click();
  const editForm = page.getByRole("form", { name: "기억 입력" });
  await editForm.getByRole("textbox", { name: "기억" }).fill("손님은 유자차에 꿀을 넣는다");
  await editForm.getByRole("button", { name: "저장" }).click();
  const edited = table.getByRole("row", { name: /손님은 유자차에 꿀을 넣는다/ });
  await expect(edited).toContainText("잠김");
  await expect(edited.getByRole("button", { name: /잠금 풀기$/ })).toBeVisible();

  // 추가 (직접 넣은 것도 잠김)
  await page.getByRole("button", { name: "기억 추가" }).click();
  const addForm = page.getByRole("form", { name: "기억 입력" });
  await addForm.getByRole("textbox", { name: "기억" }).fill("리아는 매주 화요일에 쉰다");
  await addForm.getByRole("checkbox", { name: "리아" }).check();
  await addForm.getByRole("button", { name: "저장" }).click();
  await expect(tab(page, /기억 3/)).toBeVisible();
  await expect(table.getByRole("row", { name: /리아는 매주 화요일에 쉰다/ })).toContainText("잠김");

  // 지우기 → "지운·대체된 것"에서 되살리기
  page.once("dialog", (d) => void d.accept());
  await table.getByRole("button", { name: "찻집 고양이 이름은 모카다 지우기" }).click();
  await expect(tab(page, /기억 2/)).toBeVisible();
  await expect(table.getByText("찻집 고양이 이름은 모카다")).toHaveCount(0);
  await page.getByRole("combobox", { name: "상태" }).selectOption("removed");
  await table.getByRole("button", { name: "찻집 고양이 이름은 모카다 되살리기" }).click();
  await expect(tab(page, /기억 3/)).toBeVisible();
});

/** M2-10: 답 뒤에 새로 정리된 기억이 있으면 알림 → 누르면 기억 표에서 그 항목을 강조 */
test("새 기억 알림: 답 뒤 알림을 누르면 새 항목이 강조된다", async ({ page, context, baseURL }) => {
  const { roomId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  // 화면을 연 뒤의 자동 추출(답 뒤 after()에서 도는 것)을 흉내
  await e2e("extract", { room_id: roomId });

  const room = shown(page);
  await room.getByRole("textbox", { name: "메시지" }).fill("우산 여기 두고 갈게요");
  await room.getByRole("button", { name: "보내기" }).click();

  const toast = page.getByRole("status").filter({ hasText: "새 기억 1개 · 관계 1개 변경" });
  await expect(toast).toBeVisible({ timeout: 10_000 });
  await toast.getByRole("link").click();
  await expect(page).toHaveURL(/\/memory\?since=\d+$/);

  const row = page.getByTestId("memory-table").getByRole("row", { name: /우산을 두고 갔다/ });
  await expect(row).toContainText("새로");
  await tab(page, /관계 1/).click();
  await expect(
    page.getByTestId("memory-edges").getByRole("row", { name: /친한 단골/ }),
  ).toContainText("새로");
});

/** M2-15: 여기서 갈라 시작 → 그 메시지까지를 새 방으로. 원래 방은 그대로 */
test("여기서 갈라 시작: 새 방(분기)에 그때까지의 대화와 기억", async ({
  page,
  context,
  baseURL,
}) => {
  const { roomId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await e2e("fixture", { room_id: roomId });
  const room = shown(page);
  await room.getByRole("textbox", { name: "메시지" }).fill("오늘도 유자차 주세요");
  await room.getByRole("button", { name: "보내기" }).click();
  await expect(room.getByRole("button", { name: "보내기" })).toBeVisible();
  await expect(items(page)).toHaveCount(4);

  page.once("dialog", (d) => void d.accept());
  await items(page)
    .last()
    .getByRole("button", { name: /갈라 시작/ })
    .click();
  await expect(page).not.toHaveURL(new RegExp(roomId));
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  await expect(shown(page).getByRole("heading", { name: "비 오는 찻집 (분기)" })).toBeVisible();
  await expect(items(page)).toHaveCount(4);
  await expect(items(page).nth(2)).toContainText("오늘도 유자차 주세요");

  await openMemory(page);
  await expect(page.getByTestId("memory-table")).toContainText("손님은 유자차를 좋아한다");
});

/** M2-14: 작품의 원작 기억 → 새 채팅방의 기억으로 복사 */
test("원작 기억: 작품에 넣은 인물·기억이 새 방에 들어간다", async ({ page, context, baseURL }) => {
  const { storyId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await page.goto(`/stories/${storyId}`);
  await shown(page).getByRole("link", { name: "원작 기억" }).click();
  await expect(page).toHaveURL(new RegExp(`/stories/${storyId}/canon$`));

  const nodes = page.getByRole("region", { name: "인물·장소", exact: true });
  await expect(nodes.getByTestId("canon-nodes")).toContainText("리아");
  // 나 = {{user}}: 이름은 원작에서 정하지 않는다(대화할 때 고른 페르소나)
  const userRow = nodes.getByTestId("canon-nodes").getByRole("row", { name: /\{\{user\}\}/ });
  await expect(userRow).toContainText("대화를 시작할 때 고른 페르소나");
  await userRow.getByRole("button", { name: /고치기$/ }).click();
  const userForm = page.getByRole("form", { name: "인물·장소 입력" });
  await expect(userForm.getByRole("textbox", { name: "이름" })).toHaveCount(0);
  // 설명은 페르소나 설명이 맡는다(C1 검수) — 별칭만
  await expect(userForm.getByRole("textbox", { name: "설명" })).toHaveCount(0);
  await expect(userRow).toContainText("페르소나 설명을 써요");
  await userForm.getByRole("button", { name: "취소" }).click();
  await nodes.getByRole("button", { name: "인물·장소 추가" }).click();
  const nodeForm = page.getByRole("form", { name: "인물·장소 입력" });
  await nodeForm.getByRole("textbox", { name: "이름" }).fill("모카");
  await nodeForm.getByRole("textbox", { name: "설명" }).fill("찻집 고양이");
  await nodeForm.getByRole("button", { name: "저장" }).click();
  await expect(nodes.getByTestId("canon-nodes")).toContainText("모카");

  const memories = page.getByRole("region", { name: "기억", exact: true });
  await memories.getByRole("button", { name: "기억 추가" }).click();
  const memForm = page.getByRole("form", { name: "기억 입력" });
  await memForm.getByRole("textbox", { name: "기억" }).fill("모카는 {{user}}의 무릎을 좋아한다");
  await memForm.getByRole("checkbox", { name: "모카" }).check();
  await memForm.getByRole("button", { name: "저장" }).click();
  await expect(memories.getByTestId("canon-memories")).toContainText(
    "모카는 {{user}}의 무릎을 좋아한다",
  );

  await page.goto(`/stories/${storyId}`);
  await shown(page).getByRole("button", { name: "대화 시작" }).click();
  await expect(page).toHaveURL(/\/rooms\/[0-9a-f-]{36}$/);
  await openMemory(page);
  // 원작 글의 {{user}}는 방의 페르소나 이름(여기선 닉네임 "손님")으로 바뀐다
  await expect(page.getByTestId("memory-table")).toContainText("모카는 손님의 무릎을 좋아한다");
  await tab(page, /인물·장소 3/).click();
  await expect(page.getByTestId("memory-nodes")).toContainText("모카");
});

/**
 * M2 묶음 D: 기억 보기 → 그래프 탭. 점(인물·장소, 종류별 색)·선(관계 이름·호감도), 누르면 옆 패널(관계·기억),
 * 끌어 옮긴 위치는 저장되어 새로고침해도 그 자리, 자동 배치로 되돌리기.
 */
test("기억 그래프: 점·관계 라벨, 누르면 패널, 끌어 옮긴 자리가 저장된다", async ({
  page,
  context,
  baseURL,
}) => {
  const { roomId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await e2e("fixture", { room_id: roomId });
  await openMemory(page);
  await tab(page, "그래프").click();

  const graph = page.getByTestId("memory-graph");
  const point = (name: string) => graph.locator(".react-flow__node").filter({ hasText: name });
  await expect(graph.locator(".react-flow__node")).toHaveCount(3);
  await expect(point("리아")).toBeVisible();
  await expect(point("손님")).toBeVisible();
  await expect(point("모카")).toBeVisible();
  await expect(graph.getByTestId("graph-edge-label")).toHaveText("단골 손님 +30");
  await expect(page.getByRole("list", { name: "점 색" })).toContainText("캐릭터");

  // 누르면 옆 패널: 설명·관계·그 인물에 대한 기억
  await point("모카").click();
  const panel = page.getByRole("complementary", { name: "모카 자세히" });
  await expect(panel).toContainText("찻집 고양이");
  await expect(panel).toContainText("찻집 고양이 이름은 모카다");
  await point("리아").click();
  await expect(page.getByRole("complementary", { name: "리아 자세히" })).toContainText(
    "리아 → 손님: 단골 손님 (+30)",
  );

  // 끌어 옮기면 저장 → 새로고침해도 같은 자리(점의 위치는 그래프 좌표 transform)
  const reset = page.getByRole("button", { name: "자동 배치로 되돌리기" });
  await expect(reset).toBeDisabled();
  const box = (await point("모카").boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 60, box.y + box.height / 2 + 40, { steps: 8 });
  await page.mouse.up();
  const xy = async () =>
    (await point("모카").evaluate((el) => (el as HTMLElement).style.transform))
      .match(/-?[\d.]+/g)!
      .map(Number);
  const moved = await xy();
  await expect(page.getByText("점을 끌어 옮기면 그 자리가 저장돼요")).toBeVisible();
  await page.reload();
  await tab(page, "그래프").click();
  await expect(point("모카")).toBeVisible();
  const after = await xy();
  expect(after[0]).toBeCloseTo(moved[0], 0);
  expect(after[1]).toBeCloseTo(moved[1], 0);
  await expect(reset).toBeEnabled();

  // 자동 배치로 되돌리면 위치가 지워진다(버튼이 다시 꺼짐)
  await reset.click();
  await expect(reset).toBeDisabled();
});

test("기억 그래프: 같은 기억에 함께 나온 점은 연한 선, 패널에 함께 나온 것·관계 변화", async ({
  page,
  context,
  baseURL,
}) => {
  const { roomId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await e2e("graph", { room_id: roomId });
  await openMemory(page);
  await tab(page, "그래프").click();

  const graph = page.getByTestId("memory-graph");
  const point = (name: string) => graph.locator(".react-flow__node").filter({ hasText: name });
  await expect(graph.locator(".react-flow__node")).toHaveCount(4);
  // 리아·시계탑·모카가 한 기억에 함께 → 연한 선 3개. 대체된 관계(경계)는 그리지 않는다
  await expect(graph.locator(".react-flow__edge-co")).toHaveCount(3);
  await expect(graph.getByTestId("graph-edge-label")).toHaveText("단골 손님 +30");
  await expect(page.getByText("같은 기억에 함께 나옴")).toBeVisible();

  await point("시계탑").click();
  const tower = page.getByRole("complementary", { name: "시계탑 자세히" });
  await expect(tower.getByRole("region", { name: "함께 나온 것" })).toContainText("리아 · 기억 1");
  await expect(tower.getByRole("region", { name: "함께 나온 것" })).toContainText("모카 · 기억 1");
  await expect(tower).toContainText("리아는 시계탑 아래에서 모카를 주웠다");

  await point("리아").click();
  const ria = page.getByRole("complementary", { name: "리아 자세히" });
  await expect(ria).toContainText("리아 → 손님: 단골 손님 (+30) · 3번 메시지부터");
  await expect(ria.getByRole("list", { name: "관계 변화" })).toHaveText(
    "이전: 경계 (-10) · 1~3번 메시지",
  );
});

test("기억 그래프: 노드 200개도 모두 그리고, 끌어 옮길 수 있다", async ({
  page,
  context,
  baseURL,
}) => {
  const { roomId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await e2e("big", { room_id: roomId, count: 200 });
  await openMemory(page);
  await tab(page, "그래프").click();
  const graph = page.getByTestId("memory-graph");
  await expect(graph.locator(".react-flow__node")).toHaveCount(200);
  await expect(graph.getByTestId("graph-edge-label").first()).toBeVisible();

  const node = graph.locator('.react-flow__node[aria-label="캐릭터 리아"]');
  const box = (await node.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + 80, box.y + 40, { steps: 10 });
  await page.mouse.up();
  // 저장이 끝나면 새로고침해도 옮긴 위치가 있다(자동 배치로 되돌리기가 켜짐)
  await expect
    .poll(
      async () => {
        await page.reload();
        await tab(page, "그래프").click();
        return page.getByRole("button", { name: "자동 배치로 되돌리기" }).isEnabled();
      },
      { timeout: 10_000 },
    )
    .toBe(true);
});
