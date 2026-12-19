// A failed chat turn reaches the UI as transcript state, never through
// console.error. These tests check that the desktop turn runner puts it into
// the diagnostics capture (once, scrubbed), and that the export carries it.
// The backend is a fetch fixture; nothing leaves the process.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { runKBrainTurn } = loader.loadModule("src/lib/kbrain/turn.ts");
const { installDiagnosticsCapture } = loader.loadModule("@liveagent/ui/lib/diagnostics/recentErrors.ts");
const { recordTurnFailure, resetTurnFailureDedup, formatTurnFailure } = loader.loadModule(
  "@liveagent/ui/lib/diagnostics/turnFailures.ts",
);
const { buildDiagnosticsBundle } = loader.loadModule("@liveagent/ui/lib/diagnostics/bundle.ts");

// The capture is process-wide and wraps console.error/warn; other output of the
// run may land in it, so the tests only look at entries from the turn source.
const capture = installDiagnosticsCapture();
const turnEntries = () => capture.errors().filter((entry) => entry.source === "turn");
let seenBefore = 0;
const newTurnEntries = () => turnEntries().slice(seenBefore);

test.beforeEach(() => {
  resetTurnFailureDedup();
  seenBefore = turnEntries().length;
});
test.after(() => capture.dispose());

const SECRETS = [
  "sk-fixture-provider-key-0123456789",
  "hunter2-password",
  "user-fixture",
  "private conversation text",
];
const RAW_ERROR =
  'Post "https://user-fixture:hunter2-password@llm.example.test/v1/chat/completions?api_key=sk-fixture-provider-key-0123456789": ' +
  '400 Bad Request: {"error":{"message":"bad request","request":{"model":"test","messages":[{"role":"user","content":"private conversation text"}]}}}';

const syntheticError = (runId, text) => ({
  id: `assistant-error-${runId}`,
  role: "assistant",
  content: [{ type: "text", text }],
  stop_reason: "error",
});

function sseFixture(events, runId = "r") {
  const line = (seq, type, payload) =>
    `data: ${JSON.stringify({ version: "kbrain.agent.v1", conversation_id: "s", run_id: runId, seq, type, payload })}\n\n`;
  return async (url) => {
    const path = new URL(url).pathname;
    if (path === "/v1/sessions") return Response.json({ id: "s" });
    if (path.endsWith("/runs"))
      return Response.json({ version: "kbrain.agent.v1", conversation_id: "s", run_id: runId, accepted_seq: 1 });
    if (path.endsWith("/events")) {
      return new Response(events.map(([type, payload], index) => line(index + 2, type, payload)).join(""), {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    throw new Error(`Unexpected request ${path}`);
  };
}

function turnParams(fetch, conversationId, extra = {}) {
  return {
    baseUrl: "http://fixture.test",
    fetch,
    model: { provider: "fixture-provider", model: "fixture-model" },
    sessionId: "frontend",
    conversationId,
    cwd: "/tmp",
    context: { messages: [] },
    prompt: "hello",
    signal: new AbortController().signal,
    onTextDelta() {},
    onThinkingDelta() {},
    onToolCall() {},
    onToolResult() {},
    ...extra,
  };
}

test("a failed run is recorded once with its provider, model, kind and the scrubbed error", async () => {
  const message = await runKBrainTurn(
    turnParams(
      sseFixture(
        [
          ["assistant.message.created", syntheticError("run-a", RAW_ERROR)],
          [
            "run.failed",
            { state: "failed", error: RAW_ERROR, error_detail: { kind: "bad_request", upstream_status: 400 } },
          ],
        ],
        "run-a",
      ),
      "diag-failed",
    ),
  );
  // The turn's own result is untouched: the transcript still gets the raw error.
  assert.equal(message.stopReason, "error");
  assert.equal(message.errorMessage, RAW_ERROR);
  assert.deepEqual(message.errorDetail, { kind: "bad_request", upstreamStatus: 400 });

  const entries = newTurnEntries();
  assert.equal(entries.length, 1, JSON.stringify(entries));
  const [entry] = entries;
  assert.equal(entry.level, "error");
  assert.match(
    entry.message,
    /^surface=desktop provider=fixture-provider model=fixture-model kind=bad_request status=400 error=Post "https:\/\//,
  );
  for (const secret of SECRETS) assert.ok(!entry.message.includes(secret), `leaked ${secret}: ${entry.message}`);
  // What tells failures apart stays: the host, the status line, the provider's message.
  assert.match(entry.message, /llm\.example\.test\/v1\/chat\/completions/);
  assert.match(entry.message, /400 Bad Request/);
  assert.match(entry.message, /"message":"bad request"/);
  assert.ok(entry.redactions.urlCredential >= 1 && entry.redactions.contentField >= 1);
});

test("the record names the request's model, not the label of K-brain's failure message", async () => {
  await runKBrainTurn(
    turnParams(
      sseFixture(
        [
          [
            "assistant.message.created",
            { ...syntheticError("run-m", "unexpected EOF"), model: "fixture-model @ fixture-provider" },
          ],
          ["run.failed", { state: "failed", error: "unexpected EOF" }],
        ],
        "run-m",
      ),
      "diag-model",
    ),
  );
  const entries = newTurnEntries();
  assert.equal(entries.length, 1);
  assert.equal(
    entries[0].message,
    "surface=desktop provider=fixture-provider model=fixture-model error=unexpected EOF",
  );
});

test("the accepted run id dedups a failure that has no synthetic error message", async () => {
  // The stream ends without a terminal event and without `assistant-error-<run id>`.
  // Both attempts fail with the same text; only the run id tells them apart.
  const fail = (runId, conversationId) =>
    runKBrainTurn(
      turnParams(
        sseFixture([["run.failed", { state: "failed", error: "dial tcp 10.0.0.9:443: i/o timeout" }]], runId),
        conversationId,
      ),
    );
  const first = await fail("run-p", "diag-run-id-1");
  assert.equal(first.stopReason, "error");
  assert.equal(first.responseId, undefined, "no failure message carried the run id");
  assert.equal(newTurnEntries().length, 1);

  // The same run reported again (well inside the two second text window and
  // far outside it alike) is one failure.
  recordTurnFailure({ surface: "desktop", error: "something else entirely", runId: "run-p" }, Date.now() + 60_000);
  assert.equal(newTurnEntries().length, 1, "the wrapper recorded under the accepted run id");

  // A different run with the identical text, immediately after, is a new failure.
  await fail("run-q", "diag-run-id-2");
  assert.equal(newTurnEntries().length, 2, "text dedup would have swallowed this one");
});

test("the failure shows up in the exported bundle and its summary", async () => {
  await runKBrainTurn(
    turnParams(
      sseFixture(
        [
          ["assistant.message.created", syntheticError("run-b", RAW_ERROR)],
          ["run.failed", { state: "failed", error: RAW_ERROR }],
        ],
        "run-b",
      ),
      "diag-bundle",
    ),
  );
  const bundle = buildDiagnosticsBundle({
    generatedAt: new Date("2026-03-04T05:06:07Z"),
    host: "desktop",
    app: { version: "1.0.0" },
    kbrain: { health: null, connection: { state: "unknown" } },
    settings: null,
    recentErrors: newTurnEntries(),
    appLog: [],
    logFiles: [],
    homeDirs: [],
  });
  const errors = JSON.parse(bundle.files.find((file) => file.path === "errors.json").content);
  assert.equal(errors.length, 1);
  assert.equal(errors[0].source, "turn");
  assert.match(bundle.summary, /\[turn\] surface=desktop provider=fixture-provider .*400 Bad Request/);
  for (const file of bundle.files) {
    for (const secret of SECRETS) assert.ok(!file.content.includes(secret), `${file.path} leaked ${secret}`);
  }
  for (const secret of SECRETS) assert.ok(!bundle.summary.includes(secret), `summary leaked ${secret}`);
  assert.ok(bundle.redactions.contentField >= 1, "the capture's tally reaches the preview");
});

test("a completed run records nothing", async () => {
  const message = await runKBrainTurn(
    turnParams(
      sseFixture([
        ["assistant.text.delta", { text: "ok" }],
        ["assistant.message.created", { role: "assistant", content: [{ type: "text", text: "ok" }] }],
        ["run.completed", {}],
      ]),
      "diag-ok",
    ),
  );
  assert.equal(message.stopReason, "stop");
  assert.equal(newTurnEntries().length, 0);
});

test("an error thrown by the turn is recorded and rethrown unchanged", async () => {
  const statuses = [];
  await assert.rejects(
    runKBrainTurn(
      turnParams(sseFixture([]), "diag-throw", {
        options: { client_tools: [{ name: "x" }] },
        onStatus: (status) => statuses.push(status),
      }),
    ),
    { message: "LiveAgent tools must execute in K-brain, not in the frontend" },
  );
  assert.equal(statuses.at(-1), null, "the status is still cleared");
  const entries = newTurnEntries();
  assert.equal(entries.length, 1);
  assert.equal(
    entries[0].message,
    "surface=desktop provider=fixture-provider model=fixture-model error=LiveAgent tools must execute in K-brain, not in the frontend",
  );
});

test("a stopped turn is not a failure", async () => {
  const controller = new AbortController();
  controller.abort();
  // Whether a pre-aborted turn returns or throws is the runner's business; it must not be recorded.
  await runKBrainTurn(
    turnParams(
      sseFixture([["run.failed", { state: "failed", error: "should not be reached" }]]),
      "diag-aborted",
      { signal: controller.signal, options: { client_tools: [{ name: "x" }] } },
    ),
  ).catch(() => undefined);
  assert.equal(newTurnEntries().length, 0);
});

test("the same run is recorded once; the same text again only after the dedup window", () => {
  const failure = { surface: "desktop", error: "dial tcp 192.168.1.20:443: connect: connection refused" };
  recordTurnFailure({ ...failure, runId: "run-x" }, 1_000);
  recordTurnFailure({ ...failure, runId: "run-x" }, 60_000);
  assert.equal(newTurnEntries().length, 1, "a run id is remembered without a time limit");

  recordTurnFailure({ ...failure, surface: "webui" }, 1_000);
  recordTurnFailure({ ...failure, surface: "webui" }, 2_500);
  assert.equal(newTurnEntries().length, 2, "same text inside two seconds");
  recordTurnFailure({ ...failure, surface: "webui" }, 5_000);
  assert.equal(newTurnEntries().length, 3, "same text after the window");

  assert.equal(
    formatTurnFailure({
      surface: "webui",
      error: "  x509: certificate signed by unknown authority ",
      errorDetail: { kind: "unreachable", stage: "tls" },
      providerId: "p1",
      model: "m1",
    }),
    "surface=webui provider=p1 model=m1 kind=unreachable stage=tls error=x509: certificate signed by unknown authority",
  );
  assert.equal(formatTurnFailure({ surface: "desktop", error: "" }), "surface=desktop error=unknown");
});
