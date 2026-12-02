import { expect, test } from "@playwright/test";

import { shown } from "./support/chat";
import { seedRoom } from "./support/seed";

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
