// Batch model testing shared by every provider page. No React in here so the
// queueing and classification rules can be unit-tested on their own.

export const MODEL_TEST_CONCURRENCY = 3;

export const MODEL_TEST_STATUS = {
  TESTING: "testing",
  ALIVE: "alive",
  DEAD: "dead",
  // The provider (or our own cooldown) refused to answer right now. Says nothing
  // about whether the model works, so it is not counted as dead.
  LIMITED: "limited",
};

// How "Test All" treats each kind. Kinds missing here have no cheap probe:
// a video or music test would start a real, billable generation job.
const BATCH_TEST_POLICY = {
  llm: "run",
  imageToText: "run",
  embedding: "run",
  stt: "run",
  systemone: "run",
  image: "confirm",
};

/** @returns {"run"|"confirm"|"unsupported"} */
export function getBatchTestPolicy(kind = "llm") {
  return Object.hasOwn(BATCH_TEST_POLICY, kind) ? BATCH_TEST_POLICY[kind] : "unsupported";
}

function formatWait(until, now) {
  const seconds = Math.max(1, Math.ceil((new Date(until).getTime() - now) / 1000));
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.ceil(seconds / 60)}m`;
  return `${Math.ceil(seconds / 3600)}h`;
}

/**
 * Reduce `HTTP 404: [provider/model] [404]: {"error":{"message":"No such model"}} (reset after 2m)`
 * to `HTTP 404: No such model`. The JSON may be cut off mid-way, hence no JSON.parse.
 */
function simplifyError(raw) {
  const [, status = "", rest] = raw.match(/^(HTTP \d+: )?([\s\S]*)$/);
  const text = rest
    .replace(/^\[[^\]\s]+\/[^\]\s]+\]+\s*/, "")
    .replace(/^\[\d{3}\]:\s*/, "")
    .replace(/\s*\(reset after [^)]*\)$/, "");
  const message = text.startsWith("{") && text.match(/"message"\s*:\s*"((?:[^"\\]|\\.)+)/)?.[1];
  return status + (message ? message.replace(/\\n/g, " ").replace(/\\(["\\/])/g, "$1") : text);
}

/**
 * Turn a /api/models/test body into what a model row displays.
 * `error` is the short message, `detail` the untouched one.
 */
export function classifyModelTest(data, now = Date.now()) {
  const latencyMs = Number.isFinite(data?.latencyMs) ? data.latencyMs : null;
  if (data?.ok === true) return { status: MODEL_TEST_STATUS.ALIVE, latencyMs, error: null, detail: null };

  const raw = data?.error;
  const detail = (typeof raw === "string" ? raw : raw?.message) || "Model not reachable";
  const error = simplifyError(detail);
  if (data?.cooldownUntil) {
    return {
      status: MODEL_TEST_STATUS.LIMITED,
      latencyMs: null,
      error: `Not re-tested, on cooldown for ${formatWait(data.cooldownUntil, now)}. Earlier error: ${error}`,
      detail,
    };
  }
  return {
    status: data?.status === 429 ? MODEL_TEST_STATUS.LIMITED : MODEL_TEST_STATUS.DEAD,
    latencyMs,
    error,
    detail,
  };
}

/**
 * Test one model. Resolves for every verdict about the model; throws only when
 * 9Router itself could not run the test (signed out, server down, no API key or connection, stopped).
 */
export async function requestModelTest({ model, kind }, signal) {
  let res;
  try {
    res = await fetch("/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model, kind }),
      signal,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error("Could not reach 9Router");
  }
  if (res.status === 401 || res.status === 403) throw new Error("Session expired, please sign in again");
  const data = await res.json().catch(() => null);
  signal?.throwIfAborted();
  if (data?.blocked) throw new Error(data.error);
  return classifyModelTest(data || { error: `Model test failed (HTTP ${res.status})` });
}

/**
 * Test `targets` with at most `concurrency` requests in flight.
 * The first model runs alone so an expired OAuth token is refreshed once rather
 * than by several requests at the same time. A dead model never stops the run;
 * aborting `signal` or a throwing `testModel` does, and the latter is rethrown.
 */
export async function runModelTests(targets, {
  testModel = requestModelTest,
  concurrency = MODEL_TEST_CONCURRENCY,
  signal,
  onStart,
  onResult,
}) {
  const queue = [...targets];
  let failure = null;

  const testNext = async () => {
    const target = queue.shift();
    onStart?.(target);
    let result = null;
    try {
      result = await testModel(target, signal);
    } catch (error) {
      if (!signal?.aborted) failure ??= error;
    }
    onResult?.(target, result);
  };
  const hasWork = () => queue.length > 0 && !failure && !signal?.aborted;
  const worker = async () => { while (hasWork()) await testNext(); };

  if (hasWork()) await testNext();
  await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker));
  if (failure) throw failure;
}

/** Count the verdicts for the given ids; untested ids only add to `total`. */
export function summarizeModelTests(ids, results) {
  const summary = { total: ids.length, done: 0, alive: 0, dead: 0, limited: 0 };
  for (const id of ids) {
    const status = results[id]?.status;
    if (!status || status === MODEL_TEST_STATUS.TESTING) continue;
    summary[status] += 1;
    summary.done += 1;
  }
  return summary;
}
