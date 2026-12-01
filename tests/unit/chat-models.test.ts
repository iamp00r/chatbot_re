import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  CHAT_MODELS,
  chatModelLabel,
  currentChatModel,
  isChatModelId,
  roomChatModel,
} from "@/lib/chat/models";
import { parseModelId } from "@/lib/llm/config";
import { MODEL_PRICES } from "@/lib/llm/prices";

describe("CHAT_MODELS (M1-15 허용 목록)", () => {
  it("Gemini 3.5 Flash(기본)와 Claude Sonnet 5.5 두 개", () => {
    expect(CHAT_MODELS.map((m) => m.id)).toEqual([
      "google:gemini-3.5-flash",
      "anthropic:claude-sonnet-5-5",
    ]);
  });

  it("모두 올바른 모델 ID이고 단가가 있다(프롬프트 검사기 예상 비용)", () => {
    for (const m of CHAT_MODELS) {
      expect(parseModelId(m.id).id).toBe(m.id);
      expect(MODEL_PRICES[m.id]).toBeDefined();
    }
  });

  it("DB check 제약(rooms_chat_model_allowed)과 같은 목록", () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/20261201000009_room_chat_model.sql"),
      "utf8",
    );
    const inList = sql.match(/chat_model in \(([^)]*)\)/)?.[1] ?? "";
    const allowed = [...inList.matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect(allowed).toEqual(CHAT_MODELS.map((m) => m.id));
  });
});

describe("roomChatModel — 방에 저장된 값 → 이번 답의 모델", () => {
  it("허용 목록 값은 그대로", () => {
    expect(roomChatModel("anthropic:claude-sonnet-5-5")).toBe("anthropic:claude-sonnet-5-5");
    expect(roomChatModel("google:gemini-3.5-flash")).toBe("google:gemini-3.5-flash");
  });

  it.each([
    null,
    undefined,
    "",
    "anthropic:claude-opus-5-5",
    "openai:gpt-6",
    " google:gemini-3.5-flash",
  ])("비었거나 목록 밖이면 undefined(기본 모델): %j", (v) => {
    expect(roomChatModel(v)).toBeUndefined();
  });

  it("isChatModelId는 문자열이 아니면 false", () => {
    expect(isChatModelId(42)).toBe(false);
    expect(isChatModelId({ id: "google:gemini-3.5-flash" })).toBe(false);
  });
});

describe("currentChatModel — 화면 표시", () => {
  const env = { LLM_CHAT_MODEL: "google:gemini-3.5-flash" };

  it("고른 모델이 있으면 그것", () => {
    expect(currentChatModel("anthropic:claude-sonnet-5-5", env)).toEqual({
      id: "anthropic:claude-sonnet-5-5",
      label: "Claude Sonnet 5.5",
      isDefault: false,
    });
  });

  it("없으면 기본 모델(환경 변수)", () => {
    expect(currentChatModel(null, env)).toEqual({
      id: "google:gemini-3.5-flash",
      label: "Gemini 3.5 Flash",
      isDefault: true,
    });
  });

  it("목록 밖 값이 들어 있어도 기본 모델로 본다", () => {
    expect(currentChatModel("anthropic:claude-opus-5-5", env).id).toBe("google:gemini-3.5-flash");
  });

  it("기본 모델이 목록 밖이면 모델 이름을 그대로 보인다", () => {
    expect(currentChatModel(null, { LLM_CHAT_MODEL: "google:gemini-3.5-flash-lite" })).toEqual({
      id: "google:gemini-3.5-flash-lite",
      label: "gemini-3.5-flash-lite",
      isDefault: true,
    });
  });

  it("기본 모델 설정이 비어 있어도 화면은 깨지지 않는다", () => {
    expect(currentChatModel(null, {})).toEqual({ id: null, label: "기본 모델", isDefault: true });
  });

  it("chatModelLabel: 형식이 틀린 값은 그대로", () => {
    expect(chatModelLabel("이상한값")).toBe("이상한값");
  });
});
