import { getProviderConnections } from "@/lib/localDb";
import { getModelInfo } from "@/sse/services/model.js";
import { MODEL_LOCK_ALL, getModelLockKey, isModelLockActive } from "open-sse/services/accountFallback.js";
import { stripModelContextMarker } from "open-sse/utils/modelMarkers.js";

/**
 * What the accounts behind `modelStr` can tell about a failing test:
 * - `connectionCount`: enabled accounts of its provider, null when unknown.
 * - `cooldownUntil`: set when every one of them is still cooling down for this model.
 *   A request is then refused with a copy of the earlier error and never reaches the
 *   provider, so the model must not be reported as dead.
 */
export async function getModelAccountState(modelStr) {
  try {
    const { provider, model } = await getModelInfo(stripModelContextMarker(modelStr).model);
    if (!provider) return { connectionCount: null, cooldownUntil: null };
    const connections = await getProviderConnections({ provider, isActive: true });
    const allLocked = connections.length > 0 && connections.every((c) => isModelLockActive(c, model));
    return {
      connectionCount: connections.length,
      cooldownUntil: allLocked
        ? connections.map((c) => c[getModelLockKey(model)] || c[MODEL_LOCK_ALL]).sort()[0]
        : null,
    };
  } catch {
    // Only explains a failure; never let it fail the test itself.
    return { connectionCount: null, cooldownUntil: null };
  }
}
