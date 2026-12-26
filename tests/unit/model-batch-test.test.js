import { describe, it, expect, vi, afterEach } from "vitest";
import {
  classifyModelTest,
  getBatchTestPolicy,
  requestModelTest,
  runModelTests,
  summarizeModelTests,
} from "@/shared/utils/modelTests";

const targets = (n) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, model: `p/m${i}`, kind: "llm" }));
const alive = { status: "alive", latencyMs: 1, error: null };
const dead = { status: "dead", latencyMs: 1, error: "boom" };
const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

describe("runModelTests", () => {
  it("runs the first model alone, then never exceeds the concurrency limit", async () => {
    let active = 0;
    const activeAtStart = [];
    const testModel = async () => {
      active += 1;
      activeAtStart.push(active);
      await tick();
      active -= 1;
      return alive;
    };
    await runModelTests(targets(10), { testModel, concurrency: 3 });
    expect(activeAtStart).toHaveLength(10);
    expect(activeAtStart.slice(0, 2)).toEqual([1, 1]);
    expect(Math.max(...activeAtStart)).toBe(3);
  });

  it("keeps testing after a dead model and reports results one by one", async () => {
    const events = [];
    await runModelTests(targets(3), {
      testModel: async ({ id }) => (id === "m0" ? dead : alive),
      concurrency: 1,
      onStart: ({ id }) => events.push(`start ${id}`),
      onResult: ({ id }, result) => events.push(`${id} ${result.status}`),
    });
    expect(events).toEqual(["start m0", "m0 dead", "start m1", "m1 alive", "start m2", "m2 alive"]);
  });

  it("stops on abort and reports the interrupted model as untested", async () => {
    const controller = new AbortController();
    const results = {};
    const testModel = vi.fn(async ({ id }, signal) => {
      if (id === "m1") controller.abort();
      signal.throwIfAborted();
      return alive;
    });
    await runModelTests(targets(5), {
      testModel,
      concurrency: 1,
      signal: controller.signal,
      onResult: ({ id }, result) => { results[id] = result; },
    });
    expect(testModel).toHaveBeenCalledTimes(2);
    expect(results).toEqual({ m0: alive, m1: null });
  });

  it("stops and rethrows when the dashboard cannot run tests at all", async () => {
    const testModel = vi.fn().mockRejectedValue(new Error("Could not reach 9Router"));
    await expect(runModelTests(targets(5), { testModel })).rejects.toThrow("Could not reach 9Router");
    expect(testModel).toHaveBeenCalledTimes(1);
  });

  it("does nothing for an empty list", async () => {
    const testModel = vi.fn();
    await runModelTests([], { testModel });
    expect(testModel).not.toHaveBeenCalled();
  });
});

describe("classifyModelTest", () => {
  it("separates alive, dead and rate limited", () => {
    expect(classifyModelTest({ ok: true, latencyMs: 120, status: 200 })).toEqual({ status: "alive", latencyMs: 120, error: null, detail: null });
    expect(classifyModelTest({ ok: false, latencyMs: 5, status: 404, error: "HTTP 404: nope" }))
      .toEqual({ status: "dead", latencyMs: 5, error: "HTTP 404: nope", detail: "HTTP 404: nope" });
    expect(classifyModelTest({ ok: false, status: 429, error: "HTTP 429" }).status).toBe("limited");
  });

  it("does not call a model on cooldown dead", () => {
    const now = Date.parse("2026-01-01T00:00:00Z");
    const result = classifyModelTest({ ok: false, status: 404, error: "HTTP 404: nope", cooldownUntil: "2026-01-01T00:01:30Z" }, now);
    expect(result.status).toBe("limited");
    expect(result.error).toContain("on cooldown for 2m");
    expect(result.error).toContain("HTTP 404: nope");
  });

  it("unwraps gateway envelopes, even truncated ones, and keeps the original as detail", () => {
    const raw = 'HTTP 404: [openai-compatible-chat-1/x[1m]] [404]: {"error":{"message":"No model \\"x\\" here"}} (reset after 2m)';
    expect(classifyModelTest({ error: raw })).toMatchObject({ error: 'HTTP 404: No model "x" here', detail: raw });
    expect(classifyModelTest({ error: 'HTTP 400: {"error":{"message":"Bad request beca' }).error).toBe("HTTP 400: Bad request beca");
    for (const plain of ["No response within 15s", "HTTP 401: invalid key", "HTTP 500: {\"code\":7}", "[beta] oops"]) {
      expect(classifyModelTest({ error: plain }).error).toBe(plain);
    }
  });

  it("always yields a readable error string", () => {
    expect(classifyModelTest({ error: { message: "bad key" } }).error).toBe("bad key");
    expect(classifyModelTest({}).error).toBe("Model not reachable");
  });
});

describe("requestModelTest", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("sends the model with its kind and returns the verdict", async () => {
    const fetchMock = vi.fn(async () => Response.json({ ok: true, latencyMs: 9 }));
    vi.stubGlobal("fetch", fetchMock);
    expect(await requestModelTest({ model: "p/e", kind: "embedding" })).toEqual({ status: "alive", latencyMs: 9, error: null, detail: null });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ model: "p/e", kind: "embedding" });
  });

  it("throws instead of marking models dead when signed out, offline or missing a gateway key", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ error: "Unauthorized" }, { status: 401 })));
    await expect(requestModelTest({ model: "p/m" })).rejects.toThrow("Session expired");
    vi.stubGlobal("fetch", vi.fn(async () => Response.json({ ok: false, blocked: true, error: "needs an API key" })));
    await expect(requestModelTest({ model: "p/m" })).rejects.toThrow("needs an API key");
    vi.stubGlobal("fetch", vi.fn(async () => { throw new TypeError("fetch failed"); }));
    await expect(requestModelTest({ model: "p/m" })).rejects.toThrow("Could not reach 9Router");
  });

  it("treats a crashed test route as a dead model, not a dead dashboard", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("oops", { status: 500 })));
    expect(await requestModelTest({ model: "p/m" })).toMatchObject({ status: "dead", error: "Model test failed (HTTP 500)" });
  });
});

describe("batch policy and summary", () => {
  it("never batch-runs costly kinds without asking", () => {
    for (const kind of ["llm", "embedding", "stt", "systemone", "imageToText"]) expect(getBatchTestPolicy(kind)).toBe("run");
    expect(getBatchTestPolicy("image")).toBe("confirm");
    for (const kind of ["video", "music", "tts", "constructor"]) expect(getBatchTestPolicy(kind)).toBe("unsupported");
  });

  it("counts only finished models as done", () => {
    const results = { a: alive, b: dead, c: { status: "limited" }, d: { status: "testing" }, other: alive };
    expect(summarizeModelTests(["a", "b", "c", "d", "e"], results)).toEqual({ total: 5, done: 3, alive: 1, dead: 1, limited: 1 });
  });
});
