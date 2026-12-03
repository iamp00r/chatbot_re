import { expect, test } from "@playwright/test";

import { items, shown } from "./support/chat";
import { seedRoom } from "./support/seed";
import { FAKE_SUPABASE_URL } from "./support/session";

/**
 * M2 묶음 A 기억 보기(간단). E2E에는 DB가 없어 추출이 돌지 않는다(가짜 Supabase) —
 * 메뉴·대화 상자·빈 상태·기본 노드(등장 캐릭터·나)만 본다. 추출·무효화는 tests/db/memory-pipeline.test.ts.
 */
test("채팅 ⋮ → 기억 보기: 기본 인물(캐릭터·나)과 빈 기억 안내", async ({
  page,
  context,
  baseURL,
}) => {
  await seedRoom(page, context, baseURL!, { nickname: "손님" });

  await shown(page)
    .getByRole("button", { name: /채팅방 메뉴$/ })
    .click();
  await page.getByRole("menuitem", { name: "기억 보기" }).click();

  const dialog = page.getByRole("dialog", { name: "기억 보기" });
  await expect(dialog).toBeVisible();
  await expect(dialog.getByText("아직 정리한 대화가 없어요")).toBeVisible();
  await expect(dialog.getByText("아직 뽑힌 기억이 없어요")).toBeVisible();

  await dialog.getByRole("tab", { name: /인물·대상 2/ }).click();
  const nodes = dialog.getByTestId("memory-nodes");
  await expect(nodes.getByText("리아")).toBeVisible();
  await expect(nodes.getByText("손님")).toBeVisible();

  await dialog.getByRole("tab", { name: /관계 0/ }).click();
  await expect(dialog.getByText("아직 정리된 관계가 없어요")).toBeVisible();
});

/**
 * M2 묶음 B: 기억이 프롬프트에 들어가고(줄거리 + 기억 문단), 그 답의 프롬프트 대화 상자에 "이번 답에 쓰인 기억"이 보인다.
 * E2E에는 추출이 없어 가짜 Supabase에 고정 기억(관계 1·기억 2·줄거리)을 넣는다(/__e2e/memory_fixture).
 */
test("이번 답에 쓰인 기억: 프롬프트 대화 상자에 기억·관계 목록, 프롬프트에 <기억>", async ({
  page,
  context,
  baseURL,
}) => {
  const { roomId } = await seedRoom(page, context, baseURL!, { nickname: "손님" });
  const res = await fetch(`${FAKE_SUPABASE_URL}/__e2e/memory_fixture`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ room_id: roomId }),
  });
  expect(res.ok).toBe(true);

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
});

test("기억 보기 → 줄거리: 고치면 잠기고, 잠금을 풀 수 있다", async ({ page, context, baseURL }) => {
  await seedRoom(page, context, baseURL!, { nickname: "손님" });
  await shown(page)
    .getByRole("button", { name: /채팅방 메뉴$/ })
    .click();
  await page.getByRole("menuitem", { name: "기억 보기" }).click();
  const dialog = page.getByRole("dialog", { name: "기억 보기" });
  await dialog.getByRole("tab", { name: "줄거리" }).click();
  const panel = dialog.getByTestId("memory-summary");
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
