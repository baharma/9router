import { NextResponse } from "next/server";
import { getApiKeys, getSettings } from "@/lib/localDb";
import { pingModelByKind } from "./ping";
import { getModelAccountState } from "./accountState";

// How the /v1 handlers refuse a request without a usable account. Also seen for a single
// model that no account may serve, so check the account count too.
const NO_CREDENTIALS_ERROR = /No (active )?credentials for provider/i;

// The probe goes through /v1 like any client, so without a usable key our own gateway
// refuses it. That says nothing about the model and must not be reported as such.
async function isMissingRequiredApiKey() {
  const { requireApiKey } = await getSettings();
  return !!requireApiKey && !(await getApiKeys()).some((k) => k.isActive !== false && k.key);
}

// POST /api/models/test - Ping a single model via internal completions or embeddings
export async function POST(request) {
  try {
    const { model, kind } = await request.json();
    if (!model) return NextResponse.json({ error: "Model required" }, { status: 400 });
    // Read before the ping: a failing ping puts the model on cooldown itself.
    const { connectionCount, cooldownUntil } = await getModelAccountState(model);
    const result = await pingModelByKind(model, kind || "llm");
    if (result.ok) return NextResponse.json(result);
    if (result.status === 401 && await isMissingRequiredApiKey()) {
      return NextResponse.json({ ...result, blocked: true, error: "9Router requires an API key, but none is active. Create one on the Endpoint & Key page first." });
    }
    if (connectionCount === 0 && NO_CREDENTIALS_ERROR.test(result.error)) {
      return NextResponse.json({ ...result, blocked: true, error: "No active connection for this provider. Add or enable one first." });
    }
    return NextResponse.json(cooldownUntil ? { ...result, cooldownUntil } : result);
  } catch (err) {
    return NextResponse.json({ ok: false, error: err.message }, { status: 500 });
  }
}
