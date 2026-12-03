// The session role in the WebUI sidebar (K-brain session_roles): role_json becomes the row's
// role only from the backend's field, unknown access reads as read-only, a merge that leaves the
// role out keeps it (a role never changes), a change of role re-renders the row, and a role edit
// in the settings marks the roles as in flight together with the revision it was made on.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader({ rootDir: fileURLToPath(new URL("../", import.meta.url)) });
const { normalizeGatewayConversationSummary } = loader.loadModule(
  "src/lib/sidebar/webSidebarBackend.ts",
);
const { reconcileSidebarConversations, mergeSidebarConversation } = loader.loadModule(
  "@liveagent/ui/lib/sidebar/reconcile.ts",
);
const { pendingFieldsForUpdate } = loader.loadModule("src/app/hooks/settingsEcho.ts");

const base = {
  id: "conversation",
  title: "Review",
  session_id: "kb-1",
  created_at: 1,
  updated_at: 1,
  message_count: 2,
};

test("role_json becomes the row's role, cleaned; bad or empty JSON means none", () => {
  const row = normalizeGatewayConversationSummary({
    ...base,
    role_json: JSON.stringify({
      id: "role-1",
      name: "Re‮viewer",
      avatar: { glyph: "👩‍💻x", color: "teal" },
      access: "future-value",
    }),
  });
  assert.deepEqual(row.role, {
    id: "role-1",
    name: "Reviewer",
    avatar: { glyph: "👩‍💻", color: "teal" },
    access: "readonly",
  });
  for (const role_json of ["", "  ", "{", '"role-1"', '{"name":"no id"}']) {
    assert.equal("role" in normalizeGatewayConversationSummary({ ...base, role_json }), false);
  }
});

test("a summary without the role keeps the row's role; a different role replaces it", () => {
  const before = normalizeGatewayConversationSummary({
    ...base,
    role_json: '{"id":"role-1","name":"Reviewer"}',
  });
  const page = normalizeGatewayConversationSummary({ ...base, updated_at: 2 });
  const [after] = reconcileSidebarConversations([before], [page], { authoritativeComplete: true });
  assert.deepEqual(after.role, { id: "role-1", name: "Reviewer" });
  assert.deepEqual(mergeSidebarConversation(before, page).role, { id: "role-1", name: "Reviewer" });
  const renamed = normalizeGatewayConversationSummary({
    ...base,
    role_json: '{"id":"role-1","name":"Reviewer 2"}',
  });
  const merged = mergeSidebarConversation(before, renamed);
  assert.notEqual(merged, before, "the row re-renders when its role changes");
  assert.equal(merged.role.name, "Reviewer 2");
  // An identical summary keeps the same row object.
  assert.equal(mergeSidebarConversation(before, { ...before }), before);
});

test("a role edit keeps the roles in flight; its revision rides along", () => {
  assert.deepEqual(pendingFieldsForUpdate({ roles: [], rolesRevision: 3 }), ["roles"]);
  assert.deepEqual(pendingFieldsForUpdate({ theme: "dark" }), ["theme"]);
});
