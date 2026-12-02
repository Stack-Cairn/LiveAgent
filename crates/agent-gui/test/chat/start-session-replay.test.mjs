// A restarted desktop re-follows a parent run that is still running: attaching replays it from
// accepted_seq, StartSession results included. K-brain answers a run lookup for an ended child
// run too (200), so a lookup alone would follow the long-finished child task again and replay
// its notifications, hooks and Gateway mirror. A StartSession result is followed only while the
// child's summary has active_run with the same client_request_id; otherwise the child's history
// is reconciled once.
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

const sessions = new Map();
const lookups = [];
const loader = createTsModuleLoader({
  mocks: {
    "../../../lib/kbrain/client": {
      createKBrainClient: () => ({
        getSession: async (id) => {
          const session = sessions.get(id);
          if (!session) throw Object.assign(new Error("not found"), { status: 404 });
          return session;
        },
        // K-brain's lookupRun: 200 for a run it accepted, finished or not.
        lookupRun: async (id, clientRequestId) => {
          lookups.push([id, clientRequestId]);
          return { version: "kbrain.agent.v1", conversation_id: id, run_id: "run-c", accepted_seq: 1 };
        },
      }),
    },
  },
});
const follow = loader.loadModule("src/pages/chat/childSessions/followRun.ts");

function fakeHost() {
  const calls = { loaded: [], followed: [] };
  return {
    calls,
    host: {
      isRunning: () => false,
      load: async (id) => {
        calls.loaded.push(id);
        return id;
      },
      follow: async (id, requestId) => {
        calls.followed.push([id, requestId]);
        return true;
      },
    },
  };
}

function startedResult(sessionId) {
  const text = JSON.stringify({
    session_id: sessionId,
    title: "Find typos",
    status: "started",
    client_request_id: `child-${sessionId}-task`,
    run_id: "run-c",
  });
  return { content: [{ type: "text", text }] };
}

async function replay(sessionId) {
  const { host, calls } = fakeHost();
  follow.setFollowRunHost(host);
  try {
    follow.followStartedChildSession(startedResult(sessionId));
    await new Promise((resolve) => setTimeout(resolve, 20));
  } finally {
    follow.setFollowRunHost(null);
  }
  return calls;
}

test("a replayed StartSession result of a finished child does not follow its run again", async () => {
  sessions.set("kb-done", { id: "kb-done", delegation: { state: "finished" } });
  const calls = await replay("kb-done");
  assert.deepEqual(calls.followed, [], "the finished child task was replayed as a new turn");
  assert.equal(calls.loaded.length, 1, "the child's history is reconciled once instead");
});

test("a child busy with a later turn is not followed for the old task", async () => {
  sessions.set("kb-later", {
    id: "kb-later",
    active_run: { run_id: "run-2", client_request_id: "user-turn-2" },
  });
  const calls = await replay("kb-later");
  assert.deepEqual(calls.followed, []);
});

test("a child still running the task is followed", async () => {
  sessions.set("kb-live", {
    id: "kb-live",
    active_run: { run_id: "run-c", client_request_id: "child-kb-live-task" },
  });
  const calls = await replay("kb-live");
  assert.deepEqual(
    calls.followed.map(([, requestId]) => requestId),
    ["child-kb-live-task"],
  );
});
