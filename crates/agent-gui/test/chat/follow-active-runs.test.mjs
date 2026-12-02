// Re-attaching after a session sync: a summary with active_run is followed unless another
// process runs it (external_run) or this desktop already runs the conversation. The first
// sync after start-up (a reset) is the restart case; later upserts are followed as they come.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";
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

const row = (id, extra = {}) => ({
  id,
  title: id,
  providerId: "p",
  model: "m",
  sessionId: `kb-${id}`,
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});

let syncListener = null;
let unsubscribed = 0;
const followed = [];
const hosts = [];
const env = await createDomTestEnv({
  mocks: {
    "../../../lib/kbrain/sidebarSync": {
      kBrainSidebarSync: {
        subscribe(listener) {
          syncListener = listener;
          return () => {
            unsubscribed += 1;
            syncListener = null;
          };
        },
      },
    },
    "./followRun": {
      followKBrainRun: async (run, host) => {
        followed.push(run);
        hosts.push(host);
        return "followed";
      },
      setFollowRunHost: () => {},
    },
  },
});
const { React, act, createRoot } = env;
const { useFollowActiveRuns } = env.loadModule(
  "src/pages/chat/childSessions/useFollowActiveRuns.ts",
);

function mount(params) {
  const container = document.createElement("div");
  const root = createRoot(container);
  let setParams;
  function Harness() {
    const [current, update] = React.useState(params);
    setParams = update;
    useFollowActiveRuns(current);
    return null;
  }
  act(() => root.render(React.createElement(Harness)));
  return {
    update: (next) => act(() => setParams((current) => ({ ...current, ...next }))),
    unmount: () => act(() => root.unmount()),
  };
}

test("only runs K-brain runs on its own, outside this desktop, are followed", () => {
  followed.length = 0;
  hosts.length = 0;
  const view = mount({
    kBrainBackendEnabled: true,
    isRunning: (id) => id === "local",
    sendActionRef: { current: async () => true },
    ensureGatewayBridgeConversationReadyRef: { current: async (id) => id },
  });
  try {
    syncListener({
      kind: "reset",
      conversations: [
        row("child", { activeRun: { clientRequestId: "child-kb-child-task", awaitingUser: true } }),
        row("idle"),
        row("terminal", {
          activeRun: { clientRequestId: "req-t" },
          externalRun: { client: "kn", startedAt: 1 },
        }),
        row("local", { activeRun: { clientRequestId: "req-local" } }),
        row("pending", { activeRun: { clientRequestId: "req-p" }, isPending: true }),
        row("no-session", { activeRun: { clientRequestId: "req-n" }, sessionId: undefined }),
      ],
    });
    assert.deepEqual(followed, [
      { kbrainSessionId: "kb-child", clientRequestId: "child-kb-child-task" },
    ]);
  } finally {
    view.unmount();
  }
});

test("the first sync re-attaches, later upserts follow, and the host drives the send pipeline", async () => {
  followed.length = 0;
  hosts.length = 0;
  const sent = [];
  const loaded = [];
  const running = new Set(["busy"]);
  const view = mount({
    kBrainBackendEnabled: true,
    isRunning: (id) => running.has(id),
    sendActionRef: {
      current: async (overrides) => {
        sent.push(overrides);
        return true;
      },
    },
    ensureGatewayBridgeConversationReadyRef: {
      current: async (id, options) => {
        loaded.push([id, options]);
        return id;
      },
    },
  });
  try {
    assert.ok(syncListener, "the hook subscribes to the session sync");
    // Restart: the first snapshot lists a child still waiting on an approval.
    syncListener({
      kind: "reset",
      conversations: [
        row("child", { activeRun: { clientRequestId: "child-kb-child-task", awaitingUser: true } }),
        row("busy", { activeRun: { clientRequestId: "req-busy" } }),
      ],
    });
    syncListener({ kind: "upsert", conversationId: "late", conversation: row("late", { activeRun: { clientRequestId: "req-late" } }) });
    syncListener({ kind: "delete", conversationId: "gone" });
    assert.deepEqual(
      followed.map((run) => run.clientRequestId),
      ["child-kb-child-task", "req-late"],
    );
    const host = hosts[0];
    assert.equal(await host.load("child"), "child");
    assert.deepEqual(loaded, [["child", { rebased: true }]], "a fresh history read");
    await host.follow("child", "child-kb-child-task");
    assert.deepEqual(sent, [
      {
        conversationIdOverride: "child",
        followClientRequestId: "child-kb-child-task",
        executionModeOverride: "tools",
        textOverride: "",
        uploadedFilesOverride: [],
        preserveComposerOnStart: true,
      },
    ]);
  } finally {
    view.unmount();
  }
  assert.equal(syncListener, null, "unmounting unsubscribes");
});

test("without the K-brain backend nothing subscribes", () => {
  const before = unsubscribed;
  syncListener = null;
  const view = mount({
    kBrainBackendEnabled: false,
    isRunning: () => false,
    sendActionRef: { current: async () => true },
    ensureGatewayBridgeConversationReadyRef: { current: async (id) => id },
  });
  assert.equal(syncListener, null);
  view.unmount();
  assert.equal(unsubscribed, before);
});

test("summaries carry K-brain's active_run for the follower and compare it", () => {
  const loader = createTsModuleLoader();
  const { summaryForSession } = loader.loadModule("src/lib/kbrain/history.ts");
  const session = {
    id: "kb-1",
    title: "Child",
    model: { provider: "p", model: "m" },
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    message_count: 1,
    last_seq: 3,
  };
  assert.equal(summaryForSession(session, "c1").activeRun, undefined);
  assert.deepEqual(
    summaryForSession(
      { ...session, active_run: { run_id: "r", client_request_id: " child-kb-1-task ", awaiting_user: true } },
      "c1",
    ).activeRun,
    { clientRequestId: "child-kb-1-task", awaitingUser: true },
  );
  assert.deepEqual(
    summaryForSession({ ...session, active_run: { run_id: "r", client_request_id: "x" } }, "c1")
      .activeRun,
    { clientRequestId: "x" },
  );
  // delegation.state: running/finished as is; interrupted and any future value read as
  // interrupted. Always present so a cleared delegation replaces the previous value.
  const delegated = (state) =>
    summaryForSession(
      { ...session, delegation: { initiation: "instructed", state, parent_run_id: "p", client_request_id: "c", created_at: "2026-12-01T00:00:00Z" } },
      "c1",
    ).delegationState;
  assert.equal(delegated("running"), "running");
  assert.equal(delegated("finished"), "finished");
  assert.equal(delegated("interrupted"), "interrupted");
  assert.equal(delegated("stalled"), "interrupted");
  const plain = summaryForSession(session, "c1");
  assert.ok("delegationState" in plain);
  assert.equal(plain.delegationState, undefined);
});
