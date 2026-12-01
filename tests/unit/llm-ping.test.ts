// @vitest-environment node
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const getSessionUser = vi.fn();
const getProfile = vi.fn();
const generate = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("next/server", async (orig) => ({
  ...(await orig<typeof import("next/server")>()),
  connection: vi.fn(async () => {}),
}));
vi.mock("@/lib/auth/dal", () => ({ getSessionUser, getProfile }));
vi.mock("@/lib/llm/gateway", () => ({ generate }));

const { GET } = await import("@/app/api/llm/ping/route");

const req = (qs = "") => new NextRequest(`http://localhost/api/llm/ping${qs}`);

describe("GET /api/llm/ping", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubEnv("LLM_CHAT_MODEL", "google:gemini-3.5-flash-lite");
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "test-key");
    getSessionUser.mockResolvedValue({ id: "u1", email: null, metadata: {} });
    getProfile.mockResolvedValue({ id: "u1", nickname: "하늘", avatarUrl: null });
  });

  it("로그인하지 않으면 401이고 LLM을 부르지 않는다", async () => {
    getSessionUser.mockResolvedValue(null);
    const res = await GET(req());
    expect(res.status).toBe(401);
    expect(generate).not.toHaveBeenCalled();
  });

  it("프로필이 없어도 401", async () => {
    getProfile.mockResolvedValue(null);
    expect((await GET(req())).status).toBe(401);
  });

  it("잘못된 purpose는 400", async () => {
    expect((await GET(req("?purpose=evil"))).status).toBe(400);
  });

  it("키가 없으면 변수 이름을 알려 주는 500", async () => {
    vi.stubEnv("GOOGLE_GENERATIVE_AI_API_KEY", "");
    const res = await GET(req());
    expect(res.status).toBe(500);
    expect((await res.json()).error).toMatch(/GOOGLE_GENERATIVE_AI_API_KEY/);
    expect(generate).not.toHaveBeenCalled();
  });

  it("성공하면 응답·로그 id·예상 비용을 돌려준다", async () => {
    generate.mockResolvedValue({
      text: "안녕하세요",
      metrics: {
        logId: "log-1",
        modelId: "google:gemini-3.5-flash-lite",
        inputTokens: 20,
        outputTokens: 8,
        cachedTokens: 0,
        ttftMs: null,
        totalMs: 420,
        finishReason: "stop",
      },
    });
    const res = await GET(req());
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body).toMatchObject({ ok: true, purpose: "chat", text: "안녕하세요", logId: "log-1" });
    expect(body.estimatedCostUsd).toBeGreaterThan(0);
    expect(generate).toHaveBeenCalledWith(
      { purpose: "chat", logPurpose: "test", ownerId: "u1" },
      expect.objectContaining({ maxOutputTokens: 64 }),
    );
  });

  it("공급사 오류는 502이고 원문을 응답에 담지 않는다", async () => {
    generate.mockRejectedValue(new Error("API key not valid: AIza-secret"));
    const res = await GET(req());
    expect(res.status).toBe(502);
    expect(await res.text()).not.toContain("secret");
  });
});
