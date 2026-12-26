"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { MODEL_TEST_STATUS, requestModelTest, runModelTests, summarizeModelTests } from "@/shared/utils/modelTests";

/**
 * Test state for one provider page. A target is `{ id, model, kind }`: `id` keys
 * the row, `model` is the full routed id.
 */
export function useModelTests() {
  const [results, setResults] = useState({});
  const [run, setRun] = useState(null); // { ids, running, stopped }
  const [error, setError] = useState(null); // why 9Router could not run tests at all
  const controllerRef = useRef(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  // A null result means "not tested" (stopped or interrupted).
  const setResult = useCallback((id, result) => {
    setResults((prev) => {
      const next = { ...prev };
      if (result) next[id] = result;
      else delete next[id];
      return next;
    });
  }, []);

  const testOne = useCallback(async (target) => {
    setError(null);
    setResult(target.id, { status: MODEL_TEST_STATUS.TESTING });
    try {
      setResult(target.id, await requestModelTest(target));
    } catch (err) {
      setResult(target.id, null);
      setError(err.message);
    }
  }, [setResult]);

  const testAll = useCallback(async (targets) => {
    if (controllerRef.current || targets.length === 0) return;
    const controller = new AbortController();
    controllerRef.current = controller;
    const ids = targets.map((target) => target.id);
    setError(null);
    setResults({});
    setRun({ ids, running: true, stopped: false });

    try {
      await runModelTests(targets, {
        signal: controller.signal,
        onStart: ({ id }) => setResult(id, { status: MODEL_TEST_STATUS.TESTING }),
        onResult: ({ id }, result) => setResult(id, result),
      });
    } catch (err) {
      setError(err.message);
    }
    controllerRef.current = null;
    setRun({ ids, running: false, stopped: controller.signal.aborted });
  }, [setResult]);

  const stop = useCallback(() => controllerRef.current?.abort(), []);

  return {
    results,
    error,
    testOne,
    testAll,
    stop,
    run: run && { ...run, ...summarizeModelTests(run.ids, results) },
  };
}
