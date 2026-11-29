// Review (round 2) regression for the K-brain title write-back
// (src/pages/chat/runtime/conversationTitleSync.ts). Before its PATCH an attempt marks the
// conversation's local snapshot as synced at Number.MAX_SAFE_INTEGER (so the history sync
// does not reload over the rename) and relies on the summary (success) or -1 (failure) to
// lift that mark again. An attempt cancelled while its PATCH is in flight now returns
// "stop" before either, so the MAX_SAFE_INTEGER mark stays whenever the loop that
// superseded it does not reach a PATCH of its own. ChatPage's markLocalHistorySnapshotSynced
// then keeps currentConversationHistoryUpdatedAtRef at MAX_SAFE_INTEGER, and every later
// snapshot of the open conversation (an external run, a WebUI turn) is ignored.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { createConversationTitleSyncRegistry, createKBrainTitleSyncAttempt } = loader.loadModule(
  "src/pages/chat/runtime/conversationTitleSync.ts",
);

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

const manualTimer = () => ({ setTimeout: () => ({}), clearTimeout: () => {}, now: () => 0 });

function createSidebar(rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return { peek: (id) => byId.get(id), upsertLocal: (row) => byId.set(row.id, row) };
}

async function flush() {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

for (const outcome of ["answers", "fails"]) {
  test(`a superseded attempt whose PATCH ${outcome} afterwards does not leave the MAX_SAFE_INTEGER mark`, async () => {
    const sidebar = createSidebar([{ id: "conv", title: "Fallback title", updatedAt: 1 }]);
    const marks = [];
    const markLocalHistorySnapshotSynced = (id, updatedAt) => marks.push([id, updatedAt]);
    const registry = createConversationTitleSyncRegistry({ timer: manualTimer(), log: () => {} });

    // Title job A: its PATCH is in flight.
    const patch = deferred();
    const patchStarted = deferred();
    const titleA = Promise.resolve("Generated title");
    registry.schedule(
      "conv",
      titleA,
      createKBrainTitleSyncAttempt({
        conversationId: "conv",
        titlePromise: titleA,
        automaticTitles: ["Fallback title"],
        sidebarStore: sidebar,
        isConversationRunning: () => false,
        markLocalHistorySnapshotSynced,
        renameChatHistory: (id, title) => {
          patchStarted.resolve();
          return patch.promise.then(() => ({ id, title, updatedAt: 2 }));
        },
      }),
    );
    await patchStarted.promise;
    assert.deepEqual(marks.at(-1), ["conv", Number.MAX_SAFE_INTEGER]);

    // A newer title job B for the same conversation supersedes A; it yields no title and
    // has no readable fallback, so it stops without writing anything.
    const titleB = Promise.resolve(null);
    registry.schedule(
      "conv",
      titleB,
      createKBrainTitleSyncAttempt({
        conversationId: "conv",
        titlePromise: titleB,
        automaticTitles: ["Fallback title"],
        sidebarStore: sidebar,
        isConversationRunning: () => false,
        markLocalHistorySnapshotSynced,
        renameChatHistory: () => assert.fail("job B has nothing to write"),
      }),
    );
    await flush();
    assert.equal(registry.isActive("conv"), false, "job B stopped");

    // A's PATCH settles after it was superseded.
    if (outcome === "answers") patch.resolve();
    else patch.reject(Object.assign(new Error("busy"), { status: 409 }));
    await flush();

    const last = marks.filter(([id]) => id === "conv").at(-1);
    assert.notEqual(
      last?.[1],
      Number.MAX_SAFE_INTEGER,
      `the snapshot stays marked as synced at MAX_SAFE_INTEGER (marks: ${JSON.stringify(marks)})`,
    );
  });
}
