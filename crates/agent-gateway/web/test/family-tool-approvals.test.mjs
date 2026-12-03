import assert from "node:assert/strict";
import test from "node:test";
import { createWebDomTestEnv } from "../../test/helpers/dom-test-env.mjs";
import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

function pendingSync(id, approvalId, withResult = false) {
  const toolCall = {
    type: "toolCall",
    id: "same-call",
    name: "Bash",
    arguments: { __toolApprovalPending: true, __toolApprovalId: approvalId },
  };
  const entries = [{ id: "call", kind: "tool_call", round: 1, toolCall }];
  if (withResult) entries.push({
    id: "result", kind: "tool_result", round: 1,
    toolResult: { role: "toolResult", toolCallId: toolCall.id, content: [], isError: false },
  });
  return {
    conversationId: id, reset: true, streamEpoch: "epoch", latestSeq: 1, events: [],
    activity: { runId: id, state: "running", startedSeq: 1, updatedAt: 1 },
    snapshot: { runId: id, revision: 1, asOfSeq: 1, entriesJson: JSON.stringify(entries) },
  };
}

test("late join can replay multiple approvals in a single active child and retire each marker", () => {
  const loader = createWebModuleLoader();
  const { createTranscriptStore } = loader.loadModule("src/lib/chat/transcript/transcriptStore.ts");
  const { collectConversationApprovals } = loader.loadModule("src/lib/chat/familyToolApprovals.ts");
  const store = createTranscriptStore();
  const source = { conversation_id: "child", run_id: "run" };
  const call = (seq, id, approvalId, pending = true) => ({
    ...source, seq, type: "tool_call", id, name: "Bash", round: 1,
    arguments: { __toolApprovalPending: pending, __toolApprovalId: approvalId },
  });
  const ids = () => {
    store.flush();
    return Array.from(collectConversationApprovals(store.getSnapshot(), "child", "parent"),
      item => item.approvalId);
  };
  const replay = pendingSync("child", "unused");
  store.applySync({
    ...replay, reset: false, activity: { ...replay.activity, runId: "run" },
    snapshot: null, latestSeq: 3, events: [
      { ...source, type: "run_started", seq: 1 },
      call(2, "a", "first"), call(3, "b", "second"),
    ],
  });
  assert.deepEqual(ids(), ["first", "second"]);
  store.applyEvent(call(4, "a", "first", false));
  assert.deepEqual(ids(), ["second"]);
  store.applyEvent(call(5, "a", "replacement"));
  assert.deepEqual(ids(), ["replacement", "second"]);
  store.applyEvent({ ...source, type: "run_finished", seq: 6, status: "cancelled" });
  assert.deepEqual(ids(), []);
});

test("parent and background panes share child streams and route overlapping call IDs to their owners", async () => {
  const env = await createWebDomTestEnv({ mocks: {
    "@liveagent/ui/components/chat/ToolApprovalBar": { ToolApprovalBar: () => null },
  } });
  const { useGatewayFamilyApprovals } = env.loadModule("src/app/hooks/useGatewayFamilyApprovals.tsx");
  const { createTranscriptStoreRegistry } = env.loadModule("src/lib/chat/stream/useConversationChat.ts");
  const { registerToolApprovalDecisionHandler } = env.loadModule("src/lib/chat/toolApprovalBridge.ts");
  const { retainTranscriptStream } = env.loadModule("src/lib/chat/stream/retainTranscriptStream.ts");
  const registry = createTranscriptStoreRegistry();
  let sessions = new Map([
    ["parent", { id: "parent", title: "Parent" }],
    ["child", { id: "child", parentId: "parent", title: "Child", cwd: "/child" }],
    ["grandchild", { id: "grandchild", parentId: "child", title: "" }],
    ["sibling", { id: "sibling", parentId: "parent", title: "Sibling" }],
    ["unrelated", { id: "unrelated", title: "Unrelated" }],
  ]);
  const streams = new Map();
  const api = {
    subscribeConversationStream(id, handlers) {
      assert.ok(!streams.has(id), "duplicate stream for " + id);
      streams.set(id, handlers);
      return () => streams.delete(id);
    },
  };
  const bars = new Map();
  function Pane({ id }) {
    env.React.useEffect(() => retainTranscriptStream(api, id, registry.get(id)), [id]);
    const { approvalBar } = useGatewayFamilyApprovals(id, "", sessions, registry, api);
    bars.set(id, approvalBar?.props);
    return null;
  }
  const root = env.createRoot(document.createElement("div"));
  const render = (...ids) => env.act(async () => root.render(
    env.React.createElement(env.React.Fragment, null,
      ...ids.map(id => env.React.createElement(Pane, { key: id, id }))),
  ));
  const sync = (id, result) => {
    streams.get(id).onSync(result);
    registry.get(id).flush();
  };
  const decisions = [];
  registerToolApprovalDecisionHandler(async (...args) => {
    decisions.push(args);
    return { ok: true };
  });
  try {
    await render("parent", "child");
    assert.deepEqual([...streams.keys()].sort(), ["child", "grandchild", "parent", "sibling"]);
    await env.act(async () => {
      sync("child", pendingSync("child", "permission-a"));
      sync("grandchild", pendingSync("grandchild", "permission-b"));
      sync("sibling", pendingSync("sibling", undefined));
    });
    const parent = bars.get("parent");
    assert.deepEqual(Array.from(parent.pending, item => item.sourceConversationTitle),
      ["Child", "Sibling", "grandchild"]);
    assert.equal(parent.pending[0].sourceWorkdir, "/child");
    assert.equal(bars.get("child").pending[0].sourceConversationId, "child");
    assert.equal(bars.get("child").pending[0].sourceConversationTitle, undefined);
    const grandchild = bars.get("child").pending[1];
    await bars.get("child").onDecide(grandchild.toolCallId, "deny", { reason: "later" }, grandchild);
    await parent.onDecideAll("approve");
    assert.deepEqual(JSON.parse(JSON.stringify(decisions)), [
      ["same-call", "deny", "grandchild", { reason: "later", approvalId: "permission-b" }],
      ["same-call", "approve", "child", { approvalId: "permission-a" }],
      ["same-call", "approve", "sibling", null],
      ["same-call", "approve", "grandchild", { approvalId: "permission-b" }],
    ]);
    await env.act(async () => {
      streams.get("grandchild").onEvent({ type: "run_finished", conversation_id: "grandchild",
        run_id: "grandchild", seq: 2, status: "cancelled" });
      registry.get("grandchild").flush();
      // A fresh subscription after revisiting the parent may have a cached, older
      // child turn. Its newer snapshot can already contain the tool result.
      const finished = pendingSync("child", "permission-a", true);
      finished.reset = false;
      finished.latestSeq = 4;
      finished.snapshot.asOfSeq = 4;
      sync("child", finished);
    });
    assert.deepEqual(Array.from(bars.get("parent").pending, item => item.sourceConversationId), ["sibling"]);
    assert.equal(bars.get("child"), undefined);
    await env.act(async () => {
      sync("grandchild", pendingSync("grandchild", "permission-restored"));
      sync("sibling", { ...pendingSync("sibling"), activity: null, snapshot: null });
    });
    assert.deepEqual(Array.from(bars.get("parent").pending, item => item.approvalId), ["permission-restored"]);
    const existing = streams.get("grandchild");
    sessions = new Map(sessions).set("new-child", { id: "new-child", parentId: "child", title: "New" });
    await render("parent", "child");
    assert.ok(streams.has("new-child"));
    assert.equal(streams.get("grandchild"), existing);
    sessions = new Map(sessions);
    sessions.delete("new-child");
    await render("child");
    assert.deepEqual([...streams.keys()].sort(), ["child", "grandchild"]);
    assert.equal(bars.get("child").pending[0].approvalId, "permission-restored");
  } finally {
    await env.act(async () => root.unmount());
    registerToolApprovalDecisionHandler(null);
    env.cleanup();
  }
  assert.equal(streams.size, 0);
});
