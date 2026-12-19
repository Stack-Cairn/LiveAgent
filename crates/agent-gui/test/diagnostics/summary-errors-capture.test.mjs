// Regression: the failed turn a user reports must reach the diagnostics
// summary through the real capture, not only when a test hands the bundle a
// hand-built recentErrors array.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const { loadModule } = createTsModuleLoader();
const { buildDiagnosticsBundle, selectSummaryErrors } = loadModule(
  "@liveagent/ui/lib/diagnostics/bundle.ts",
);
const { createDiagnosticsCapture } = loadModule("@liveagent/ui/lib/diagnostics/recentErrors.ts");

function input(recentErrors) {
  return {
    generatedAt: new Date("2026-03-04T06:00:00Z"),
    host: "desktop",
    app: { version: "1.0.0" },
    kbrain: { health: null, connection: { state: "disconnected" } },
    settings: null,
    recentErrors,
    appLog: [],
    logFiles: [],
  };
}

test("a failed turn survives a burst of console errors after it", () => {
  let clock = Date.UTC(2026, 2, 4, 5, 30, 0);
  const capture = createDiagnosticsCapture({ console: { error() {}, warn() {} } }, () => clock);
  capture.record({
    level: "error",
    source: "turn",
    message: "surface=desktop provider=p kind=network error=dial tcp: timeout",
  });
  // A render loop or a polling failure: the same console error, 250 times in a
  // few seconds after the failure (well inside the summary's one-minute window).
  for (let index = 0; index < 250; index += 1) {
    clock += 10;
    capture.record({ level: "error", source: "console", message: "Warning: render loop" });
  }
  const bundle = buildDiagnosticsBundle(input(capture.errors()));
  assert.match(
    bundle.summary,
    /\[turn\] surface=desktop/,
    "the failed turn line is missing from the summary",
  );
  assert.ok(
    JSON.parse(bundle.files.find((file) => file.path === "errors.json").content).some(
      (entry) => entry.source === "turn",
    ),
    "the failed turn is missing from errors.json",
  );
});

test("the window is anchored on the latest failed turn by time, not by arrival order", () => {
  const now = Date.UTC(2026, 2, 4, 5, 30, 0);
  const day = 24 * 60 * 60_000;
  const error = (at, source, message) => ({ at, level: "error", source, message });
  // Arrival order: the current failure and the console error next to it, then
  // a terminal replayed from history (turnReducer/transcriptStore pass the
  // Gateway's original timestamp), which is a day old.
  const lines = selectSummaryErrors([
    error(now, "turn", "turn-current"),
    error(now + 1000, "console", "next-to-current"),
    error(now - day, "turn", "turn-replayed"),
  ]);
  assert.ok(
    lines.some(({ entry }) => entry.message === "next-to-current"),
    `console error next to the current failure was dropped: ${JSON.stringify(lines.map(({ entry }) => entry.message))}`,
  );
});
