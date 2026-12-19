// Regression: the failed-turn buffer keeps the newest failures by time. A burst
// of replayed terminals (turnReducer/transcriptStore record them with the
// Gateway's original, older timestamp) must not evict the failure the user is
// reporting.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const { loadModule } = createTsModuleLoader();
const { buildDiagnosticsBundle } = loadModule("@liveagent/ui/lib/diagnostics/bundle.ts");
const { createDiagnosticsCapture } = loadModule("@liveagent/ui/lib/diagnostics/recentErrors.ts");

test("replayed old failures do not evict the current failed turn", () => {
  const now = Date.UTC(2026, 2, 4, 5, 30, 0);
  const day = 24 * 60 * 60_000;
  const capture = createDiagnosticsCapture({ console: { error() {}, warn() {} } }, () => now);
  capture.record({ level: "error", source: "turn", message: "turn-current", at: now });
  // Opening a conversation whose history holds 20 failed runs from yesterday.
  for (let index = 0; index < 20; index += 1) {
    capture.record({
      level: "error",
      source: "turn",
      message: `turn-replayed-${index}`,
      at: now - day + index * 1000,
    });
  }
  const errors = capture.errors();
  assert.ok(
    errors.some((entry) => entry.message === "turn-current"),
    "the current failure was evicted by replayed history",
  );
  const bundle = buildDiagnosticsBundle({
    generatedAt: new Date(now + 60_000),
    host: "webui",
    app: { version: "1.0.0" },
    kbrain: { health: null, connection: { state: "disconnected" } },
    settings: null,
    recentErrors: errors,
    appLog: capture.log(),
    logFiles: [],
  });
  assert.match(bundle.summary, /\[turn\] turn-current/);
});
