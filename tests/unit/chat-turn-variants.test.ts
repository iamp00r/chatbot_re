import type { SupabaseClient } from "@supabase/supabase-js";
import { describe, expect, it, vi } from "vitest";

import { isSettled, variantsOf } from "@/hooks/use-room-stream";

vi.mock("server-only", () => ({}));
vi.mock("@/app/rooms/actions", () => ({ getSavedReply: vi.fn() }));

const { beginRegenerate, saveReply, selectVariant, TurnRuleError } =
  await import("@/lib/chat/turn");

/** supabase-js에서 쓰는 부분(rpc, from().insert())만 흉내 내고 부른 순서를 기록한다 */
function fakeSupabase(rpcResult: { data?: unknown; error?: { code: string; message: string } }) {
  const calls: string[] = [];
  const client = {
    rpc: vi.fn(async (name: string, args: unknown) => {
      calls.push(`rpc:${name}:${JSON.stringify(args)}`);
      return { data: rpcResult.data ?? null, error: rpcResult.error ?? null };
    }),
    from: vi.fn(() => ({
      insert: vi.fn(async (row: Record<string, unknown>) => {
        calls.push(`insert:variant=${row.variant}:selected=${row.is_selected}`);
        return { error: null };
      }),
    })),
  };
  return { client: client as unknown as SupabaseClient, calls };
}

describe("beginRegenerate", () => {
  it("DB 함수 결과를 숫자로 돌려준다", async () => {
    const { client } = fakeSupabase({ data: { seq: "4", variant: 2, characterId: "c1" } });
    await expect(beginRegenerate(client, "r1")).resolves.toEqual({
      seq: 4,
      variant: 2,
      characterId: "c1",
    });
  });

  it.each([
    ["P0002", "not_found"],
    ["22023", "not_regenerable"],
    ["54000", "variant_limit"],
  ])("오류 코드 %s → %s", async (code, expected) => {
    const { client } = fakeSupabase({ error: { code, message: "x" } });
    const error = await beginRegenerate(client, "r1").catch((e: unknown) => e);
    expect(error).toBeInstanceOf(TurnRuleError);
    expect((error as InstanceType<typeof TurnRuleError>).code).toBe(expected);
  });

  it("모르는 오류는 일반 오류", async () => {
    const { client } = fakeSupabase({ error: { code: "XX000", message: "boom" } });
    const error = await selectVariant(client, "r1", 4, 1).catch((e: unknown) => e);
    expect(error).not.toBeInstanceOf(TurnRuleError);
    expect((error as Error).message).toBe("boom");
  });
});

describe("saveReply", () => {
  const base = {
    id: "m1",
    roomId: "r1",
    seq: 4,
    characterId: "c1",
    content: "답",
    presentCharacterIds: [],
  };

  it("첫 답(variant 0)은 선택된 채로 넣기만 한다", async () => {
    const { client, calls } = fakeSupabase({});
    await saveReply(client, base);
    expect(calls).toEqual(["insert:variant=0:selected=true"]);
  });

  it("재생성(variant > 0)은 선택 안 된 채로 넣고 선택을 옮긴다", async () => {
    const { client, calls } = fakeSupabase({});
    await saveReply(client, { ...base, variant: 2 });
    expect(calls).toEqual([
      "insert:variant=2:selected=false",
      'rpc:select_variant:{"p_room_id":"r1","p_seq":4,"p_variant":2}',
    ]);
  });
});

describe("variantsOf · isSettled", () => {
  const msg = { id: "m1", seq: 4, role: "character" as const, characterId: "c1", content: "답" };

  it("후보 목록이 없으면 자기 하나", () => {
    expect(variantsOf(msg)).toEqual([{ id: "m1", variant: 0, content: "답" }]);
    expect(variantsOf({ ...msg, variant: 3 })[0].variant).toBe(3);
  });

  it("중단된 답은 저장된 것으로 본다", () => {
    expect(isSettled(msg)).toBe(true);
    expect(isSettled({ ...msg, status: "stopped" })).toBe(true);
    expect(isSettled({ ...msg, status: "streaming" })).toBe(false);
    expect(isSettled({ ...msg, status: "error" })).toBe(false);
  });
});
