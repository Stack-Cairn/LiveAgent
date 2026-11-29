// Review regression for the K-brain title write-back loop
// (src/pages/chat/runtime/conversationTitleSync.ts): deleting the conversation
// cancels the loop (cleanupDeletedConversation -> registry.cancel), but an
// attempt whose PATCH is already in flight still upserts the rename summary
// into the sidebar when it answers, bringing the deleted row back.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { createConversationTitleSyncRegistry, createKBrainTitleSyncAttempt } = loader.loadModule(
  "src/pages/chat/runtime/conversationTitleSync.ts",
);

function deferred() {
  let resolve;
  const promise = new Promise((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function createSidebar(rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    byId,
    peek: (id) => byId.get(id),
    upsertLocal: (row) => byId.set(row.id, row),
    removeLocal: (id) => byId.delete(id),
  };
}

const manualTimer = () => ({
  setTimeout: () => ({}),
  clearTimeout: () => {},
  now: () => 0,
});

test("a title write that answers after the conversation was deleted does not bring the row back", async () => {
  const sidebar = createSidebar([
    { id: "conv", title: "Fallback title", updatedAt: 1, cwd: "/w" },
  ]);
  const rename = deferred();
  const renameStarted = deferred();
  const registry = createConversationTitleSyncRegistry({ timer: manualTimer(), log: () => {} });
  const titlePromise = Promise.resolve("Generated title");
  registry.schedule(
    "conv",
    titlePromise,
    createKBrainTitleSyncAttempt({
      conversationId: "conv",
      titlePromise,
      automaticTitles: ["Fallback title"],
      sidebarStore: sidebar,
      isConversationRunning: () => false,
      markLocalHistorySnapshotSynced: () => {},
      renameChatHistory: (id, title) => {
        renameStarted.resolve();
        return rename.promise.then(() => ({ id, title, updatedAt: 2, cwd: "/w" }));
      },
    }),
  );
  await renameStarted.promise;

  // The user deletes the conversation while the PATCH is in flight:
  // the delete flow drops the row, cleanupDeletedConversation cancels the loop.
  sidebar.removeLocal("conv");
  registry.cancel("conv");
  assert.equal(registry.isActive("conv"), false);

  // K-brain had applied the PATCH before the DELETE and answers 200.
  rename.resolve();
  await rename.promise;
  await new Promise((resolve) => setTimeout(resolve, 0));

  assert.equal(
    sidebar.byId.has("conv"),
    false,
    `deleted conversation reappeared in the sidebar as ${JSON.stringify(sidebar.byId.get("conv"))}`,
  );
});
