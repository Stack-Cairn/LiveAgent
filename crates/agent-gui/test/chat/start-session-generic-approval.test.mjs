// Under auto_review an instructed StartSession can first raise K-brain's
// generic approval (tool "StartSession", plain allow_once/reject options, NO detail). Only a
// request that carries detail.kind "start_session" is the three-answer suggestion; K-brain's
// generic gate does not know reason "do_here" (docs/liveagent-backend.md, "模型开子会话";
// internal/backend/start_session.go askStartSession is the only reader of that reason).
// The desktop and the WebUI must keep the generic approval bar for such a request.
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

const instructedArgs = {
  title: "Review the parser",
  brief: "Read src/parser.ts and list every unchecked index access.",
  initiation: "instructed",
};

function sseStream() {
  let controller;
  const stream = new ReadableStream({
    start(value) {
      controller = value;
    },
  });
  return {
    response: new Response(stream, { headers: { "content-type": "text/event-stream" } }),
    emit: (event) =>
      controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`)),
    close: () => controller.close(),
  };
}

/** Runs one desktop K-brain turn whose StartSession call raises K-brain's generic approval. */
async function runGenericApproval(answer) {
  const loader = createTsModuleLoader({
    mocks: {
      "../../../lib/chat/messages/uiMessages": {
        updateLiveRound: (rounds, number, apply) =>
          rounds.map((round) => (round.round === number ? apply(round) : round)),
        collapseThinking: (round) => round,
        upsertToolCallToRound: (round) => round,
        attachToolResultToRound: (round) => round,
        appendTextDeltaToRound: (round) => round,
        appendThinkingDeltaToRound: (round) => round,
        upsertHostedSearchToRound: (round) => round,
      },
      "../../../lib/chat/conversation/conversationState": {
        appendMessagesToConversation: (state, messages) => ({ ...state, messages }),
      },
      "../../../lib/chat/history/chatHistory": { buildConversationStateFromWindow: (window) => window },
      "../../../lib/kbrain/history": { getKBrainHistoryWindow: async () => ({ messages: [] }) },
      "./runtimeConnection": {
        getConfiguredKBrainConnection: () => ({ baseUrl: "http://generic.test" }),
        resolveKBrainClientOptions: (options) => ({
          ...options,
          baseUrl: options.baseUrl ?? "http://generic.test",
        }),
        getKBrainRuntimeConnection: () => undefined,
      },
      "../childSessions/followRun": { followStartedChildSession: () => {} },
    },
  });
  const mapping = loader.loadModule("src/lib/kbrain/mapping.ts");
  const approvals = loader.loadModule("src/lib/tools/toolApproval.ts");
  const { runKBrainConversationTurn } = loader.loadModule(
    "src/pages/chat/turns/runKBrainConversationTurn.ts",
  );
  mapping.setKBrainSessionId("parent-g", "kb-parent-g");
  const stream = sseStream();
  const base = { version: "kbrain.agent.v1", conversation_id: "kb-parent-g", run_id: "run-g" };
  let seq = 1;
  const emit = (type, payload) => stream.emit({ ...base, seq: ++seq, type, payload });
  const posted = [];
  let pendingSeen;
  const unsubscribe = approvals.subscribeToolApprovalsForConversation("parent-g", () => {
    const pending = approvals.listPendingToolApprovalsForConversation("parent-g");
    if (pending.length === 0 || pendingSeen) return;
    pendingSeen = pending[0];
    queueMicrotask(() => approvals.answerToolApproval(pending[0].toolCallId, ...answer));
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === "/v1/health") {
      return Response.json({
        status: "ok",
        version: "kbrain.agent.v1",
        capabilities: { model_child_sessions: 1 },
      });
    }
    if (path === "/v1/sessions/kb-parent-g/runs") {
      return Response.json({ ...base, accepted_seq: 1 }, { status: 202 });
    }
    if (path.endsWith("/events")) {
      queueMicrotask(() => {
        emit("tool.call", {
          tool_call: { id: "call-generic", name: "StartSession", arguments: instructedArgs },
        });
        emit("approval.reviewed", {
          phase: "action",
          tool: "StartSession",
          tool_call_id: "call-generic",
          report: { risk: "medium", reason: "needs a person" },
        });
        // server.go waitPermission for the run's own gate: allow_once + reject, no detail.
        emit("permission.requested", {
          permission_id: "perm-g",
          tool: "StartSession",
          description: "StartSession",
          tool_call_id: "call-generic",
          options: [
            { id: "allow_once", label: "Allow once", kind: "allow_once" },
            { id: "reject", label: "Reject", kind: "reject_once" },
          ],
        });
      });
      return stream.response;
    }
    if (path === "/v1/sessions/kb-parent-g/permissions/perm-g") {
      posted.push(JSON.parse(init.body));
      queueMicrotask(() => {
        emit("permission.resolved", { permission_id: "perm-g" });
        emit("tool.result", {
          tool_result: {
            id: "call-generic",
            name: "StartSession",
            output: "permission denied",
            is_error: true,
          },
        });
        emit("run.completed", {});
        stream.close();
      });
      return Response.json({ ok: true });
    }
    throw new Error(`unexpected ${init.method ?? "GET"} ${url}`);
  };
  try {
    await runKBrainConversationTurn({
      conversationId: "parent-g",
      sessionId: "parent-g",
      trajectoryMessageId: "turn-g",
      effectiveWorkdir: "/w",
      runtime: {},
      selectedModel: { customProviderId: "p", model: "m" },
      providerId: "fixture",
      model: "m",
      cancellation: { userStop: new AbortController() },
      buildPreparedContext: () => ({ messages: [{ role: "user", content: "open a child for it" }] }),
      getNextConversationState: () => ({
        segments: [{ messages: [{ role: "user", id: "u1", content: "open a child for it" }] }],
      }),
      batchLiveRoundsUpdate() {},
      gatewayBridgeEvents: {
        queueEvent() {},
        queueToken() {},
        queueToolStatus() {},
        emitError: (error) => assert.fail(error),
      },
      hookLifecycle: {
        startAgent() {},
        startTurn() {},
        ensureMessageEnded() {},
        endTurn() {},
        endAgent() {},
      },
      updateToolStatus() {},
      applyConversationState() {},
      freezeGatewayFinalProjection() {},
      settleLiveTranscript() {},
      persistConversationWithHistorySync: async () => true,
    });
  } finally {
    unsubscribe();
    globalThis.fetch = originalFetch;
  }
  return { posted, pendingSeen };
}

test("desktop: K-brain's generic StartSession approval (no detail) keeps the generic bar", async () => {
  const { pendingSeen, posted } = await runGenericApproval(["deny"]);
  assert.ok(pendingSeen, "the approval reached the desktop");
  assert.equal(posted.length, 1);
  assert.equal(
    pendingSeen.detail,
    undefined,
    `a request without detail.kind "start_session" must not become the suggestion card ` +
      `(its "do it here" sends reason do_here, which K-brain's generic gate does not know); ` +
      `got detail ${JSON.stringify(pendingSeen.detail)}`,
  );
});

test("WebUI: a pending instructed StartSession call is not read as a suggestion card", () => {
  const loader = createTsModuleLoader();
  const { pendingToolApprovalFromToolCall, TOOL_APPROVAL_PENDING_ARG } = loader.loadModule(
    "@liveagent/ui/lib/chat/toolApprovalArgs.ts",
  );
  // What the desktop syncs for the generic approval above: the call's own arguments plus the
  // pending mark. Nothing in it says K-brain asked with detail.kind "start_session".
  const item = pendingToolApprovalFromToolCall({
    id: "call-generic",
    name: "StartSession",
    arguments: { ...instructedArgs, [TOOL_APPROVAL_PENDING_ARG]: true },
  });
  assert.ok(item, "the call is pending");
  assert.equal(
    item.detail,
    undefined,
    `the WebUI shows the three-answer card for K-brain's generic gate; got ${JSON.stringify(item.detail)}`,
  );
});
