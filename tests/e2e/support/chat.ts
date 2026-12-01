import type { Page } from "@playwright/test";

/**
 * 채팅 화면 E2E 도우미 (M1-8에서 모음). 메시지 li 안에는 도구 줄(다시 생성·수정·삭제) 버튼 글자도 있어서,
 * li 전체 글이 아니라 이름 + 본문(`[data-message-body]`)만 비교한다.
 */

/** 보이는 화면만(Next.js가 떠난 화면을 숨겨 DOM에 남기므로) */
export function shown(page: Page) {
  return page.locator("main").filter({ visible: true });
}

/** 대화 목록의 메시지(직접 자식 li — 메시지 안의 목록 항목과 섞이지 않게) */
export function items(page: Page) {
  return shown(page).getByRole("list", { name: "대화" }).locator(":scope > li");
}

/** 메시지마다 이름 + 본문(도구 줄 버튼 글자는 빼고) */
export async function transcript(page: Page) {
  return items(page).evaluateAll((lis) =>
    lis.map((li) => {
      const name = li.querySelector(":scope > div > div > span")?.textContent ?? "";
      const body = li.querySelector("[data-message-body]")?.textContent ?? "";
      return name + body;
    }),
  );
}

/** 마지막이 아닌 메시지의 도구 줄은 말풍선을 눌러야(포커스) 보인다 */
export async function openTools(page: Page, index: number) {
  const item = items(page).nth(index);
  await item.locator("[data-message-body]").click();
  return item.getByRole("toolbar", { name: "메시지 도구" });
}
