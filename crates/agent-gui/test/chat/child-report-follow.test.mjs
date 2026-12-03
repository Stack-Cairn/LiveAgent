// A child session's run end can start its parent's run to take the report (K-brain
// child_reports). The terminal event names that run in `parent_run`; the desktop follows it
// with the phase-2 follower. Without the field nothing is followed, and the same run reached
// again through the sidebar's active_run (or the restart re-attach) is a duplicate.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  key: (index) => [...storage.keys()][index] ?? null,
  get length() {
    return storage.size;
  },
};

const loader = createTsModuleLoader();
const { runKBrainTurn } = loader.loadModule("src/lib/kbrain/turn.ts");
const { kbrainParentRunOf } = loader.loadModule("src/lib/kbrain/childReports.ts");
const mapping = loader.loadModule("src/lib/kbrain/mapping.ts");
const follow = loader.loadModule("src/pages/chat/childSessions/followRun.ts");

const PARENT_RUN = {
  session_id: "kb-parent",
  client_request_id: "childreport-kb-parent-0123456789abcdef",
};

// A K-brain fixture whose event stream ends with the given terminal event.
function fixture(terminal, payload) {
  let seq = 1;
  const event = (type, body, runId = "r") =>
    `data: ${JSON.stringify({ version: "kbrain.agent.v1", conversation_id: "s", run_id: runId, seq: ++seq, type, payload: body })}\n\n`;
  return async (url) => {
    const path = new URL(url).pathname;
    if (path === "/v1/sessions") return Response.json({ id: "s" });
    if (path.endsWith("/runs")) {
      return Response.json({ version: "kbrain.agent.v1", conversation_id: "s", run_id: "r", accepted_seq: 1 });
    }
    if (path.endsWith("/events")) {
      return new Response(
        // Another run's terminal event with parent_run belongs to that run, not this one.
        event("run.completed", { parent_run: { session_id: "kb-other", client_request_id: "x" } }, "other") +
          event("assistant.text.delta", { text: "done" }) +
          event(terminal, payload),
        { headers: { "Content-Type": "text/event-stream" } },
      );
    }
    throw new Error(`Unexpected request ${path}`);
  };
}

async function runChild(terminal, payload) {
  const parentRuns = [];
  await runKBrainTurn({
    baseUrl: "http://fixture.test",
    fetch: fixture(terminal, payload),
    model: { provider: "fixture", model: "test" },
    sessionId: "frontend",
    conversationId: `child-${terminal}-${Math.random()}`,
    cwd: "/tmp",
    context: { messages: [] },
    prompt: "go",
    signal: new AbortController().signal,
    onTextDelta() {},
    onThinkingDelta() {},
    onToolCall() {},
    onToolResult() {},
    onParentRun: (ref) => parentRuns.push(ref),
  }).catch((error) => {
    // A failed run rejects; the callback has run before that.
    if (terminal !== "run.failed") throw error;
  });
  return parentRuns;
}

const expected = { sessionId: "kb-parent", clientRequestId: PARENT_RUN.client_request_id };

test("a terminal event with parent_run reports the parent's run, for every way a run ends", async () => {
  for (const terminal of ["run.completed", "run.failed", "run.cancelled"]) {
    assert.deepEqual(await runChild(terminal, { parent_run: PARENT_RUN }), [expected], terminal);
  }
});

test("without parent_run (older backend, busy parent, no delegated report) nothing is reported", async () => {
  assert.deepEqual(await runChild("run.completed", {}), []);
  assert.deepEqual(await runChild("run.completed", { parent_run: { session_id: "kb-parent" } }), []);
});

test("only terminal events carry parent_run; malformed refs are ignored", () => {
  assert.equal(kbrainParentRunOf({ type: "run.progress", payload: { parent_run: PARENT_RUN } }), undefined);
  assert.equal(kbrainParentRunOf({ type: "run.completed", payload: { parent_run: "kb-parent" } }), undefined);
  assert.equal(
    kbrainParentRunOf({ type: "run.completed", payload: { parent_run: { session_id: " ", client_request_id: "c" } } }),
    undefined,
  );
  assert.deepEqual(
    kbrainParentRunOf({ type: "run.cancelled", payload: { parent_run: { session_id: " kb-p ", client_request_id: " c " } } }),
    { sessionId: "kb-p", clientRequestId: "c" },
  );
});

function fakeHost(active = true) {
  const calls = { loaded: [], followed: [] };
  const running = new Set();
  return {
    calls,
    host: {
      isRunning: (id) => running.has(id),
      load: async (id) => {
        calls.loaded.push(id);
        return id;
      },
      follow: async (id, requestId) => {
        calls.followed.push([id, requestId]);
        running.add(id);
        await new Promise((resolve) => setTimeout(resolve, 5));
        running.delete(id);
        return true;
      },
      runIsActive: async () => active,
    },
  };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

test("the parent's run is followed in the parent conversation, once across triggers", async () => {
  const { host, calls } = fakeHost();
  follow.setFollowRunHost(host);
  try {
    mapping.setKBrainSessionId("parent-conversation", "kb-parent-follow");
    const ref = { sessionId: "kb-parent-follow", clientRequestId: "childreport-kb-parent-follow-1" };
    follow.followParentRun(ref);
    // The sidebar sees the same run in the parent's active_run a moment later.
    const again = await follow.followKBrainRun({
      kbrainSessionId: ref.sessionId,
      clientRequestId: ref.clientRequestId,
    });
    assert.equal(again, "duplicate");
    await settle();
    assert.deepEqual(calls.followed, [["parent-conversation", ref.clientRequestId]]);
    // Restart re-attach after the run ended: still a duplicate, no replay.
    assert.equal(
      await follow.followKBrainRun({ kbrainSessionId: ref.sessionId, clientRequestId: ref.clientRequestId }),
      "duplicate",
    );
  } finally {
    follow.setFollowRunHost(null);
  }
});

test("a parent run K-brain no longer runs only reloads the parent's history", async () => {
  const { host, calls } = fakeHost(false);
  follow.setFollowRunHost(host);
  try {
    mapping.setKBrainSessionId("parent-ended", "kb-parent-ended");
    follow.followParentRun({ sessionId: "kb-parent-ended", clientRequestId: "childreport-ended" });
    await settle();
    assert.deepEqual(calls.followed, []);
    assert.deepEqual(calls.loaded, ["parent-ended"]);
  } finally {
    follow.setFollowRunHost(null);
  }
});

test("without a follow host (K-brain backend off) a parent run is ignored", async () => {
  follow.setFollowRunHost(null);
  assert.equal(
    await follow.followKBrainRun({ kbrainSessionId: "kb-x", clientRequestId: "childreport-kb-x-1" }),
    "unavailable",
  );
  follow.followParentRun({ sessionId: "kb-x", clientRequestId: "childreport-kb-x-2" });
});
