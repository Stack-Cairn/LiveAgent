// Child-session fields in the WebUI sidebar: a parent's pending reports clear and a child's
// backend session id stays when a history.list page (non-authoritative reconcile) lands after
// the sync rows. Uses the real normalizer and the real reconcile the sidebar store runs for a
// first-page refresh (store.ts runFirstPageRequest).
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

const base = {
  id: "parent",
  title: "Refactor",
  session_id: "kb-parent",
  created_at: 1,
  updated_at: 1,
  message_count: 2,
};

test("a history.list page without pending reports clears the parent's pending list and hold", () => {
  // Row as the sync (or an earlier page) delivered it: reports waiting, hold set.
  const before = normalizeGatewayConversationSummary({
    ...base,
    pending_child_reports: [{ session_id: "kb-child", title: "Find typos", state: "completed" }],
    child_reports_held: true,
  });
  assert.equal(before.pendingChildReports?.length, 1);
  // The model took the reports (the user sent a message); the next page has neither field.
  const page = normalizeGatewayConversationSummary({ ...base, updated_at: 2, message_count: 4 });
  const [after] = reconcileSidebarConversations([before], [page], { authoritativeComplete: true });
  assert.equal(after.messageCount, 4);
  assert.equal(after.pendingChildReports, undefined, "stale pending reports survived the page");
  assert.equal(after.childReportsHeld, undefined, "stale 'paused' hint survived the page");
});

test("a legacy (non-authoritative) upsert without the fields clears them as well", () => {
  const before = normalizeGatewayConversationSummary({
    ...base,
    pending_child_reports: [{ session_id: "kb-child", title: "Find typos", state: "completed" }],
  });
  const next = normalizeGatewayConversationSummary({ ...base, updated_at: 2 });
  const merged = mergeSidebarConversation(before, next);
  assert.equal(merged.pendingChildReports, undefined);
});

test("WebUI over the desktop: a history.list page keeps the child's K-brain session id", () => {
  // Sync row (desktop publish → history_sync.rs): session_id is the K-brain session.
  const synced = normalizeGatewayConversationSummary({
    id: "desktop-child",
    title: "Find typos",
    session_id: "kb-child",
    parent_id: "desktop-parent",
    origin: "model",
    depth: 1,
    created_at: 1,
    updated_at: 1,
    message_count: 2,
  });
  // history.list over the desktop (kbrain_history.rs summary()): session_id is the desktop id.
  const listed = normalizeGatewayConversationSummary({
    id: "desktop-child",
    title: "Find typos",
    session_id: "desktop-child",
    parent_id: "desktop-parent",
    origin: "model",
    depth: 1,
    created_at: 1,
    updated_at: 1,
    message_count: 2,
  });
  const [after] = reconcileSidebarConversations([synced], [listed], {
    authoritativeComplete: true,
  });
  // Report rows and StartSession cards look the child up by its K-brain id (child_reports
  // session_id); with the desktop id they show "not in the list" and cannot open it.
  assert.equal(after.sessionId, "kb-child");
});
