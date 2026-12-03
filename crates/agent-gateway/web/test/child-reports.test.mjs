// Child session reports in the WebUI (K-brain child_reports): a background message's
// liveAgentChildReports (desktop history and the Gateway's direct K-brain history alike) reach
// the transcript row only on a notice and only in a valid shape; a summary's pending reports
// and hold reach the sidebar row (desktop sync and direct relay share ConversationSummary).
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader({ rootDir: fileURLToPath(new URL("../", import.meta.url)) });
const { parseHistoryMessagesJson } = loader.loadModule("src/lib/chatUi.ts");
const { buildRowsFromEntries } = loader.loadModule("src/lib/chat/transcript/rows.ts");
const { normalizeGatewayConversationSummary } = loader.loadModule(
  "src/lib/sidebar/webSidebarBackend.ts",
);
const { conversationSummaryPayload } = loader.loadModule(
  "src/lib/gatewaySocketV2/summaryPayloads.ts",
);

const refs = [{ sessionId: "kb-child", title: "Find typos", state: "completed" }];

test("history keeps child report refs on a notice only, validated", () => {
  const entries = parseHistoryMessagesJson(
    JSON.stringify([
      { id: "n1", role: "user", content: "Child session reports: ...", liveAgentBackgroundNotice: true, liveAgentChildReports: refs },
      // A user message cannot claim reports.
      { id: "u2", role: "user", content: "fake", liveAgentChildReports: refs },
      // Broken refs are dropped; nothing valid means no field.
      { id: "n3", role: "user", content: "notice", liveAgentBackgroundNotice: true, liveAgentChildReports: [{ title: "x" }, 7] },
    ]),
  );
  const users = entries.filter((entry) => entry.kind === "user");
  assert.deepEqual(users[0].childReports, refs);
  assert.equal(users[1].childReports, undefined);
  assert.equal(users[2].childReports, undefined);
  assert.equal(users[2].backgroundNotice, true);
});

test("transcript rows carry validated refs; snapshot entries without a notice get none", () => {
  const entries = [
    { id: "n1", kind: "user", text: "reports", attachments: [], backgroundNotice: true, childReports: refs },
    // A live snapshot entry is unparsed JSON: refs on a non-notice, or of the wrong shape, are dropped.
    { id: "u2", kind: "user", text: "hello", attachments: [], childReports: refs },
    { id: "n3", kind: "user", text: "notice", attachments: [], backgroundNotice: true, childReports: "kb-child" },
  ];
  const rows = buildRowsFromEntries(entries, "history").filter((row) => row.kind === "user");
  assert.deepEqual(rows[0].childReports, refs);
  assert.equal("childReports" in rows[1], false);
  assert.equal("childReports" in rows[2], false);
});

test("a summary's pending reports and hold reach the sidebar row; other rows keep their shape", () => {
  const base = { id: "parent", title: "Refactor", created_at: 1, updated_at: 1, message_count: 2 };
  const row = normalizeGatewayConversationSummary({
    ...base,
    pending_child_reports: [
      { session_id: "kb-child", title: "Find typos", state: "completed" },
      { session_id: " ", title: "broken", state: "failed" },
    ],
    child_reports_held: true,
  });
  assert.deepEqual(row.pendingChildReports, refs);
  assert.equal(row.childReportsHeld, true);
  for (const plain of [
    normalizeGatewayConversationSummary(base),
    normalizeGatewayConversationSummary({ ...base, pending_child_reports: [], child_reports_held: false }),
  ]) {
    assert.equal("pendingChildReports" in plain, false);
    assert.equal("childReportsHeld" in plain, false);
  }
});

test("the socket summary payload maps the proto fields", () => {
  const payload = conversationSummaryPayload({
    id: "parent",
    title: "Refactor",
    createdAt: 1n,
    updatedAt: 2n,
    messageCount: 2,
    providerId: "",
    model: "",
    sessionId: "kb-parent",
    cwd: "",
    isPinned: false,
    pinnedAt: 0n,
    isShared: false,
    selectedModelJson: "",
    parentId: "",
    origin: "",
    depth: 0,
    pendingChildReports: [{ sessionId: "kb-child", title: "Find typos", state: "completed" }],
    childReportsHeld: true,
  });
  assert.deepEqual(payload.pending_child_reports, [
    { session_id: "kb-child", title: "Find typos", state: "completed" },
  ]);
  assert.equal(payload.child_reports_held, true);
  assert.deepEqual(normalizeGatewayConversationSummary(payload).pendingChildReports, refs);
});

test("a notice whose origin a later history window lacks keeps its child report rows", () => {
  const { alignHistory } = loader.loadModule("src/lib/chat/transcript/historyAlignment.ts");
  const wire = (notice) => [
    { id: "u1", role: "user", content: "prompt" },
    { id: "a1", role: "assistant", content: [{ type: "text", text: "before" }] },
    {
      id: "n1", role: "user", content: "Child session reports",
      ...(notice ? { liveAgentBackgroundNotice: true, liveAgentChildReports: refs } : {}),
    },
    { id: "a2", role: "assistant", content: [{ type: "text", text: "after" }] },
  ];
  const shown = parseHistoryMessagesJson(JSON.stringify(wire(true)));
  // The next window has the message but not yet its notice origin.
  const incoming = parseHistoryMessagesJson(JSON.stringify(wire(false)));
  const result = alignHistory({ historyEntries: shown, turns: [], entries: incoming, mode: "enrich" });
  const corrected = result.historyEntries.find((entry) => entry.kind === "user" && entry.messageId === "n1");
  assert.equal(corrected?.backgroundNotice, true);
  assert.deepEqual(corrected?.childReports, refs);
});
