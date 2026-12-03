// The desktop sidebar sync must resolve a child's parentId even when the
// K-brain change feed delivers the child before a parent that has no local alias yet.
// onSnapshot and onChanges both map every listed session before converting any.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const storage = new Map();
globalThis.localStorage ??= {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  clear: () => storage.clear(),
  key: (index) => [...storage.keys()][index] ?? null,
  get length() {
    return storage.size;
  },
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function session(id, overrides = {}) {
  return {
    id,
    title: id,
    cwd: "/repo/a",
    model: { provider: "fixture", model: "test" },
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:01Z",
    message_count: 1,
    last_seq: 1,
    ...overrides,
  };
}

function createFixture() {
  let configuration;
  const loader = createTsModuleLoader({
    mocks: {
      "@liveagent/app/shims/tauriCore": {
        invoke: async (command) =>
          command === "gateway_status"
            ? { online: false, agentId: "", sessionId: "" }
            : { accepted: true, needsResync: false },
      },
      "./client": { createKBrainClient: () => ({}) },
      "./sessionSync": {
        createKBrainSessionSync: (options) => {
          configuration = options;
          return {
            isHealthy: () => true,
            restart() {},
            requestRescan() {},
            acquire: () => () => {},
            getSnapshot: () => undefined,
            waitForRevision: async () => {},
          };
        },
      },
      "./sessionSyncState": {
        setKBrainMutationSync() {},
        confirmKBrainMutation: async () => {},
        hasKBrainMutationSync: () => false,
      },
    },
  });
  // history.ts is real: summaryForSession resolves parent_session_id through the mapping.
  const { kBrainSidebarSync } = loader.loadModule("src/lib/kbrain/sidebarSync.ts");
  const mapping = loader.loadModule("src/lib/kbrain/mapping.ts");
  const stop = kBrainSidebarSync.subscribe(() => {});
  return { sync: kBrainSidebarSync, mapping, stop, get configuration() { return configuration; } };
}

const upsert = (value, revision) => ({ id: value.id, revision, kind: "upsert", listed: true, session: value });
const workdirs = [{ cwd: "/repo/a", count: 2, updated_at: "2026-12-01T00:00:01Z" }];

test("a child delivered before its unaliased parent in one change batch keeps its parentId", async (t) => {
  storage.clear();
  const fixture = createFixture();
  t.after(fixture.stop);
  fixture.configuration.onSnapshot({ epoch: "e", revision: "0", sessions: new Map(), workdirs: [] });
  fixture.configuration.onHealth(true);
  await sleep(0);

  // Created outside this window (kn terminal, another install): neither has an alias yet.
  // The parent kept chatting after the child was created, so its change comes later.
  const parent = session("kb-parent", { updated_at: "2026-12-01T00:00:09Z" });
  const child = session("kb-child", { parent_session_id: "kb-parent", origin: "user", depth: 1 });
  fixture.configuration.onChanges({
    epoch: "e",
    revision: "2",
    changes: [upsert(child, "1"), upsert(parent, "2")],
    workdirs,
  });

  const delayed = session("kb-leaf", { parent_session_id: "kb-middle", origin: "model" });
  fixture.configuration.onChanges({ epoch: "e", revision: "3", changes: [upsert(delayed, "3")], workdirs });
  const middle = session("kb-middle", { parent_session_id: "kb-parent", origin: "model" });
  fixture.configuration.onChanges({ epoch: "e", revision: "4", changes: [upsert(middle, "4")], workdirs });
  const parentId = fixture.mapping.getKBrainConversationId("kb-parent");
  assert.ok(parentId, "the parent got a local alias");
  const listed = fixture.sync.list(1, 50, { kind: "all" }).items;
  assert.equal(listed.find((row) => row.sessionId === "kb-leaf").parentId, fixture.mapping.getKBrainConversationId("kb-middle"));
  assert.equal(listed.find((row) => row.sessionId === "kb-middle").parentId, parentId);
  const childRow = listed.find((item) => item.sessionId === "kb-child");
  assert.ok(childRow, "the child is listed");
  assert.equal(childRow.depth, 1);
  assert.equal(
    childRow.parentId,
    parentId,
    "the child must nest under its parent instead of showing as a top-level row",
  );
});
