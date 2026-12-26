"use client";

import { useState } from "react";
import PropTypes from "prop-types";
import Button from "./Button";
import { ConfirmModal } from "./Modal";
import { translate } from "@/i18n/runtime";
import { MODEL_TEST_STATUS, getBatchTestPolicy } from "@/shared/utils/modelTests";

const targetShape = PropTypes.shape({
  id: PropTypes.string.isRequired,
  model: PropTypes.string.isRequired,
  kind: PropTypes.string,
});

const runShape = PropTypes.shape({
  running: PropTypes.bool.isRequired,
  stopped: PropTypes.bool.isRequired,
  total: PropTypes.number.isRequired,
  done: PropTypes.number.isRequired,
  alive: PropTypes.number.isRequired,
  dead: PropTypes.number.isRequired,
  limited: PropTypes.number.isRequired,
});

/** "Test All" / "Stop" button. `targets` are the models shown on the page, all of one `kind`. */
export function ModelTestAllButton({ targets, kind = "llm", run, onTestAll, onStop }) {
  const [confirming, setConfirming] = useState(false);
  if (targets.length === 0) return null;

  if (run?.running) {
    return (
      <Button size="sm" variant="secondary" icon="stop_circle" onClick={onStop}>
        {translate("Stop")}
      </Button>
    );
  }

  const policy = getBatchTestPolicy(kind);
  return (
    <>
      <Button
        size="sm"
        variant="secondary"
        icon="science"
        disabled={policy === "unsupported"}
        title={translate(policy === "unsupported"
          ? "Not available here: every test would start a real, billable generation job"
          : "Test all models on this page (Dead/Alive check)")}
        onClick={() => policy === "confirm" ? setConfirming(true) : onTestAll(targets)}
      >
        {translate("Test All")}
      </Button>
      <ConfirmModal
        isOpen={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() => { setConfirming(false); onTestAll(targets); }}
        title={translate("Test All")}
        message={`${translate("Each test generates one real image and is billed by the provider. Images to generate:")} ${targets.length}`}
        confirmText={translate("Test All")}
        variant="primary"
      />
    </>
  );
}

ModelTestAllButton.propTypes = {
  targets: PropTypes.arrayOf(targetShape).isRequired,
  kind: PropTypes.string,
  run: runShape,
  onTestAll: PropTypes.func.isRequired,
  onStop: PropTypes.func.isRequired,
};

/** Quota hint before a run, then progress and the alive/dead tally. */
export function ModelTestSummary({ targets, kind = "llm", run, error }) {
  const errorLine = error && <p role="alert" className="mb-3 break-words text-xs text-red-500">{translate(error)}</p>;
  if (!run) {
    if (errorLine) return errorLine;
    if (targets.length === 0 || getBatchTestPolicy(kind) === "unsupported") return null;
    return (
      <p className="mb-3 text-xs text-text-muted">
        {translate("Test All sends one small real request per model, so it uses some of your quota.")}
      </p>
    );
  }

  return (
    <>
      <div className="mb-3 flex flex-col gap-1.5" role="status">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
          <span className="text-text-muted">
            <span>{`${run.done}/${run.total}`}</span>{" "}
            <span>{translate(run.running ? "tested, running..." : run.stopped ? "tested, stopped" : "tested")}</span>
          </span>
          <span className="font-medium text-emerald-600 dark:text-emerald-400">{run.alive} <span>{translate("alive")}</span></span>
          <span className="font-medium text-rose-600 dark:text-rose-400">{run.dead} <span>{translate("dead")}</span></span>
          {run.limited > 0 && (
            <span
              className="font-medium text-amber-600 dark:text-amber-400"
              title={translate("The provider is limiting requests right now, so these models may still work. Try again later.")}
            >
              {run.limited} <span>{translate("rate limited")}</span>
            </span>
          )}
        </div>
        {run.running && (
          <div className="h-1 w-full overflow-hidden rounded-full bg-border">
            <div className="h-full bg-primary transition-all" style={{ width: `${(run.done / run.total) * 100}%` }} />
          </div>
        )}
        {!run.running && run.dead + run.limited > 0 && (
          <p className="text-xs text-text-muted">
            {translate("Models that failed are paused for a short cooldown. Other models on the same account keep working.")}
          </p>
        )}
      </div>
      {errorLine}
    </>
  );
}

ModelTestSummary.propTypes = {
  targets: PropTypes.arrayOf(targetShape).isRequired,
  kind: PropTypes.string,
  run: runShape,
  error: PropTypes.string,
};

const ROW_STYLES = {
  [MODEL_TEST_STATUS.ALIVE]: { border: "border-green-500/40", icon: "check_circle", iconColor: "#22c55e", text: "text-emerald-600 dark:text-emerald-400" },
  [MODEL_TEST_STATUS.DEAD]: { border: "border-red-500/40", icon: "cancel", iconColor: "#ef4444", text: "text-rose-600 dark:text-rose-400" },
  [MODEL_TEST_STATUS.LIMITED]: { border: "border-amber-500/40", icon: "hourglass_top", iconColor: "#f59e0b", text: "text-amber-600 dark:text-amber-400" },
};
const UNTESTED_ROW_STYLE = { border: "border-border", icon: "smart_toy", iconColor: undefined, text: "" };

/** Border and icon of a model row for its latest test result. */
export function getModelTestRowStyle(result) {
  return ROW_STYLES[result?.status] || UNTESTED_ROW_STYLE;
}

const STATUS_LABELS = {
  [MODEL_TEST_STATUS.ALIVE]: "Alive",
  [MODEL_TEST_STATUS.DEAD]: "Dead",
  [MODEL_TEST_STATUS.LIMITED]: "Rate limited",
};

/** Verdict line under a model id: status, latency and the readable error. */
export function ModelTestResult({ result }) {
  const label = STATUS_LABELS[result?.status];
  if (!label) return null;
  return (
    <p className={`max-w-full break-words text-[11px] sm:max-w-[360px] ${getModelTestRowStyle(result).text}`}>
      <span className="font-medium">{translate(label)}</span>
      {result.latencyMs !== null && <span>{` · ${result.latencyMs}ms`}</span>}
      {result.error && <span className="line-clamp-3" title={result.detail}>{result.error}</span>}
    </p>
  );
}

export const modelTestResultShape = PropTypes.shape({
  status: PropTypes.oneOf(Object.values(MODEL_TEST_STATUS)).isRequired,
  latencyMs: PropTypes.number,
  error: PropTypes.string,
  detail: PropTypes.string,
});

ModelTestResult.propTypes = { result: modelTestResultShape };
