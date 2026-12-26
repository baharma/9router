import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

const mocks = vi.hoisted(() => ({ getProviderConnections: vi.fn(), getApiKeys: vi.fn(), getSettings: vi.fn() }));

vi.mock("@/lib/localDb", () => mocks);
vi.mock("@/sse/services/model.js", () => ({
  getModelInfo: async (model) => ({ provider: model.split("/")[0], model: model.split("/")[1] }),
}));
vi.mock("@/shared/utils/machineId", () => ({ getConsistentMachineId: async () => "cli-token" }));

import { POST } from "@/app/api/models/test/route.js";

const future = (ms) => new Date(Date.now() + ms).toISOString();
const chatOk = { choices: [{ message: { content: "hi" } }] };

async function testModel(body) {
  const res = await POST(new Request("http://localhost/api/models/test", { method: "POST", body: JSON.stringify(body) }));
  return res.json();
}

describe("POST /api/models/test", () => {
  beforeEach(() => {
    mocks.getApiKeys.mockResolvedValue([]);
    mocks.getSettings.mockResolvedValue({ requireApiKey: false });
    mocks.getProviderConnections.mockResolvedValue([]);
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: { message: "nope" } }, { status: 404 })));
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("reports a missing gateway API key as a setup problem", async () => {
    fetch.mockImplementation(async () => Response.json({ error: { message: "Missing API key" } }, { status: 401 }));
    mocks.getSettings.mockResolvedValue({ requireApiKey: true });
    mocks.getApiKeys.mockResolvedValue([{ key: "sk-off", isActive: false }]);
    expect(await testModel({ model: "p/a" })).toMatchObject({ ok: false, blocked: true });

    // With a usable key a 401 comes from the provider, so it is about the model.
    mocks.getApiKeys.mockResolvedValue([{ key: "sk-on", isActive: true }]);
    expect(await testModel({ model: "p/a" })).not.toHaveProperty("blocked");
  });

  it("flags a failure when every active account was already on cooldown for that model", async () => {
    const soon = future(30_000);
    mocks.getProviderConnections.mockResolvedValue([{ modelLock_a: future(90_000) }, { modelLock___all: soon }]);
    expect(await testModel({ model: "p/a" })).toMatchObject({ ok: false, cooldownUntil: soon });
  });

  it("does not flag it when an account was free, or the lock belongs to another model", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ modelLock_a: future(90_000) }, {}]);
    expect(await testModel({ model: "p/a" })).not.toHaveProperty("cooldownUntil");
    mocks.getProviderConnections.mockResolvedValue([{ modelLock_b: future(90_000) }]);
    expect(await testModel({ model: "p/a" })).not.toHaveProperty("cooldownUntil");
  });

  it("reports a model that answers as alive even if a lock was present", async () => {
    mocks.getProviderConnections.mockResolvedValue([{ modelLock_a: future(90_000) }]);
    fetch.mockImplementation(async () => Response.json(chatOk));
    const result = await testModel({ model: "p/a" });
    expect(result.ok).toBe(true);
    expect(result).not.toHaveProperty("cooldownUntil");
  });

  it("still tests the model when the cooldown lookup fails", async () => {
    mocks.getProviderConnections.mockRejectedValue(new Error("db locked"));
    fetch.mockImplementation(async () => Response.json(chatOk));
    expect((await testModel({ model: "p/a" })).ok).toBe(true);
  });

  it("explains a timeout in plain words", async () => {
    vi.spyOn(AbortSignal, "timeout").mockReturnValue(AbortSignal.abort(new DOMException("timed out", "TimeoutError")));
    fetch.mockImplementation(async (_url, { signal }) => { signal.throwIfAborted(); });
    expect(await testModel({ model: "p/a" })).toMatchObject({ ok: false, status: 504, error: "No response within 15s" });
  });

  it("reports a provider without an enabled connection as a setup problem", async () => {
    fetch.mockImplementation(async () => Response.json({ error: { message: "No active credentials for provider: p" } }, { status: 404 }));
    expect(await testModel({ model: "p/a" })).toMatchObject({ ok: false, blocked: true, error: expect.stringContaining("No active connection") });

    // An enabled account that merely may not serve this one model must not stop the run.
    mocks.getProviderConnections.mockResolvedValue([{ id: "c1" }]);
    expect(await testModel({ model: "p/a" })).not.toHaveProperty("blocked");
  });

  it("accepts an empty transcript for the silent speech-to-text sample", async () => {
    fetch.mockImplementation(async () => Response.json({ text: "" }));
    expect((await testModel({ model: "p/a", kind: "stt" })).ok).toBe(true);
    fetch.mockImplementation(async () => Response.json({}));
    expect((await testModel({ model: "p/a", kind: "stt" })).ok).toBe(false);
  });
});
