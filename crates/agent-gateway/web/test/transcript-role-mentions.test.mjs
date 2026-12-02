// The roles a WebUI message named, as the desktop reports them on its user_message: the tab
// shows the roles it asked for at once, the desktop's list (named_role_ids, its run's
// referenced_roles) replaces it, and the requested roles the desktop's own table refused
// (dropped_roles) are listed on the row, so the tab says those mentions had no effect.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader({ rootDir: fileURLToPath(new URL("../", import.meta.url)) });
const { createTranscriptStore } = loader.loadModule("src/lib/chat/transcript/transcriptStore.ts");

const text = "ask [role: Reviewer](role:reviewer) and [role: Planner](role:planner)";
const userRow = (store) => {
  store.flush();
  return store.getSnapshot().rows.find((row) => row.kind === "user");
};

test("the desktop's named roles replace the requested ones and the refused ones are listed", () => {
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({
    clientRequestId: "req-1",
    text,
    namedRoleIds: ["reviewer", "planner"],
  });
  assert.deepEqual(userRow(store).namedRoleIds, ["reviewer", "planner"]);

  store.applyEvent({
    type: "user_message",
    conversation_id: "conv-1",
    run_id: "run-1",
    client_request_id: "req-1",
    seq: 1,
    message: text,
    message_id: "user-1",
    named_role_ids: ["reviewer"],
    dropped_roles: [{ id: "planner", name: "Planner" }],
  });
  const row = userRow(store);
  assert.deepEqual(row.namedRoleIds, ["reviewer"], "only the role the run named");
  assert.deepEqual(row.droppedRoles, [{ id: "planner", name: "Planner" }]);
});

test("a message the desktop named no role for has no role chips", () => {
  const store = createTranscriptStore();
  store.applyEvent({
    type: "user_message",
    conversation_id: "conv-1",
    run_id: "run-2",
    seq: 1,
    message: text,
    message_id: "user-2",
    named_role_ids: [],
  });
  assert.equal(userRow(store).namedRoleIds, undefined);
});
