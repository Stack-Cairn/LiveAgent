// The StartSession suggestion: K-brain's permission request carries detail {kind:
// "start_session"}; the desktop keeps it on the pending approval, the approval bar shows the
// three-answer card, and each answer reaches K-brain as its own decision ("do it here" is a
// reject with reason do_here). The WebUI reads the same card from the mark the desktop (or the
// Gateway) stamps only when K-brain sent that detail.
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

const detail = {
  kind: "start_session",
  title: "Review the parser",
  brief: "Read src/parser.ts and list every unchecked index access.",
  reason: "It is independent of the refactor in this conversation.",
};

let ReactForIcons;
const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": new Proxy(
      {},
      {
        get: () =>
          function Icon(props) {
            const { className: _className, ...rest } = props ?? {};
            return ReactForIcons.createElement("svg", rest);
          },
      },
    ),
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
  },
});
const { React, act, createRoot } = env;
ReactForIcons = React;
const { ToolApprovalBar } = env.loadModule("@liveagent/ui/components/chat/ToolApprovalBar.tsx");

function mountBar(pending) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const decisions = [];
  act(() =>
    root.render(
      React.createElement(ToolApprovalBar, {
        pending,
        onDecide: async (...args) => {
          decisions.push(args);
          return { ok: true };
        },
        onDecideAll: async () => {},
      }),
    ),
  );
  return {
    container,
    decisions,
    action: (name) => container.querySelector(`[data-start-session-action="${name}"]`),
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

test("a StartSession suggestion shows its own card with the three answers in order", async () => {
  const item = { toolCallId: "call-1", toolName: "StartSession", detail, sourceConversationId: "child", sourceConversationTitle: "Review", approvalId: "permission" };
  const bar = mountBar([item]);
  try {
    const card = bar.container.querySelector('[data-testid="start-session-approval"]');
    assert.ok(card, "the suggestion card replaces the generic approval bar");
    assert.equal(bar.container.querySelector('[data-testid="tool-approval"]'), null);
    assert.match(card.textContent, /Review the parser/);
    assert.match(card.textContent, /chat\.childSessions\.suggest\.reason/);
    assert.match(card.querySelector("[data-start-session-brief]").textContent, /unchecked index/);
    const order = [...card.querySelectorAll("[data-start-session-action]")].map(
      (button) => button.dataset.startSessionAction,
    );
    assert.deepEqual(order, ["start", "doHere", "decline"]);

    await act(async () => bar.action("start").click());
    await act(async () => bar.action("doHere").click());
    await act(async () => bar.action("decline").click());
    assert.deepEqual(bar.decisions, [
      ["call-1", "approve", undefined, item],
      ["call-1", "deny", { reason: "do_here" }, item],
      ["call-1", "deny", undefined, item],
    ]);
  } finally {
    await bar.cleanup();
  }
});

test("a long task description starts folded and unfolds", async () => {
  const long = { ...detail, brief: Array.from({ length: 12 }, (_, i) => `step ${i}`).join("\n") };
  const bar = mountBar([{ toolCallId: "call-2", toolName: "StartSession", detail: long }]);
  try {
    const brief = bar.container.querySelector("[data-start-session-brief]");
    assert.match(brief.className, /line-clamp-4/);
    const toggle = bar.container.querySelector('button[aria-expanded="false"]');
    assert.equal(toggle.textContent, "chat.childSessions.showMore");
    await act(async () => toggle.click());
    assert.doesNotMatch(
      bar.container.querySelector("[data-start-session-brief]").className,
      /line-clamp-4/,
    );
  } finally {
    await bar.cleanup();
  }
});

test("other approvals keep the generic bar", async () => {
  const bar = mountBar([{ toolCallId: "call-3", toolName: "Bash", summary: "ls" }]);
  try {
    assert.ok(bar.container.querySelector('[data-testid="tool-approval"]'));
    assert.equal(bar.container.querySelector('[data-testid="start-session-approval"]'), null);
  } finally {
    await bar.cleanup();
  }
});

test("the WebUI reads the card only from the synced suggestion mark", () => {
  const loader = createTsModuleLoader();
  const {
    pendingToolApprovalFromToolCall,
    TOOL_APPROVAL_PENDING_ARG,
    TOOL_APPROVAL_START_SESSION_ARG,
    TOOL_APPROVAL_SYNTHETIC_ARG_KEYS,
  } = loader.loadModule("@liveagent/ui/lib/chat/toolApprovalArgs.ts");
  const args = {
    title: detail.title,
    brief: detail.brief,
    initiation: "suggested",
    reason: detail.reason,
    [TOOL_APPROVAL_PENDING_ARG]: true,
  };
  assert.deepEqual(
    pendingToolApprovalFromToolCall({
      id: "call-1",
      name: "StartSession",
      arguments: { ...args, [TOOL_APPROVAL_START_SESSION_ARG]: { ...detail, title: " Review the parser " } },
    }).detail,
    detail,
  );
  assert.equal(
    "detail" in pendingToolApprovalFromToolCall({ id: "call-1", name: "StartSession", arguments: args }),
    false,
    "the call's own arguments never make the card",
  );
  assert.ok(
    TOOL_APPROVAL_SYNTHETIC_ARG_KEYS.includes(TOOL_APPROVAL_START_SESSION_ARG),
    "a model cannot write the mark into its own arguments",
  );
  assert.equal(
    "detail" in
      pendingToolApprovalFromToolCall({ id: "call-2", name: "Bash", arguments: { command: "ls", [TOOL_APPROVAL_PENDING_ARG]: true } }),
    false,
  );
});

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

async function runSuggestion(answer) {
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
        getConfiguredKBrainConnection: () => ({ baseUrl: "http://suggest.test" }),
        resolveKBrainClientOptions: (options) => ({
          ...options,
          baseUrl: options.baseUrl ?? "http://suggest.test",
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
  mapping.setKBrainSessionId("parent", "kb-parent");
  const stream = sseStream();
  const base = { version: "kbrain.agent.v1", conversation_id: "kb-parent", run_id: "run-1" };
  let seq = 1;
  const emit = (type, payload) => stream.emit({ ...base, seq: ++seq, type, payload });
  const posted = [];
  let pendingSeen;
  const unsubscribe = approvals.subscribeToolApprovalsForConversation("parent", () => {
    const pending = approvals.listPendingToolApprovalsForConversation("parent");
    if (pending.length === 0 || pendingSeen) return;
    pendingSeen = pending[0];
    queueMicrotask(() => approvals.answerToolApproval(pending[0].toolCallId, ...answer));
  });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const path = new URL(url).pathname;
    if (path === "/v1/health") {
      return Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities: { model_child_sessions: 1 } });
    }
    if (path === "/v1/sessions/kb-parent/runs") {
      return Response.json({ ...base, accepted_seq: 1 }, { status: 202 });
    }
    if (path.endsWith("/events")) {
      queueMicrotask(() => {
        emit("tool.call", {
          tool_call: {
            id: "call-start",
            name: "StartSession",
            arguments: { title: detail.title, brief: detail.brief, initiation: "suggested", reason: detail.reason },
          },
        });
        emit("permission.requested", {
          permission_id: "perm-1",
          tool: "StartSession",
          description: `Open a child session: ${detail.title}`,
          tool_call_id: "call-start",
          options: [
            { id: "allow_once", kind: "allow_once" },
            { id: "do_here", kind: "reject_once" },
            { id: "reject", kind: "reject_once" },
          ],
          detail,
        });
      });
      return stream.response;
    }
    if (path === "/v1/sessions/kb-parent/permissions/perm-1") {
      posted.push(JSON.parse(init.body));
      queueMicrotask(() => {
        emit("permission.resolved", { permission_id: "perm-1" });
        emit("tool.result", { tool_result: { id: "call-start", name: "StartSession", output: "ok" } });
        emit("assistant.text.delta", { text: "Done." });
        emit("run.completed", {});
        stream.close();
      });
      return Response.json({ ok: true });
    }
    throw new Error(`unexpected ${init.method ?? "GET"} ${url}`);
  };
  try {
    await runKBrainConversationTurn({
      conversationId: "parent",
      sessionId: "parent",
      trajectoryMessageId: "turn-1",
      effectiveWorkdir: "/w",
      runtime: {},
      selectedModel: { customProviderId: "p", model: "m" },
      providerId: "fixture",
      model: "m",
      cancellation: { userStop: new AbortController() },
      buildPreparedContext: () => ({ messages: [{ role: "user", content: "refactor" }] }),
      getNextConversationState: () => ({
        segments: [{ messages: [{ role: "user", id: "u1", content: "refactor" }] }],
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

test("each answer reaches K-brain as its decision and the pending item keeps the detail", async () => {
  const cases = [
    [["approve"], { decision: "allow_once" }],
    [["deny", { reason: "do_here" }], { decision: "reject", reason: "do_here" }],
    [["deny"], { decision: "reject" }],
  ];
  for (const [answer, expected] of cases) {
    const { posted, pendingSeen } = await runSuggestion(answer);
    assert.deepEqual(pendingSeen.detail, detail, `${answer[0]}: the card content`);
    assert.equal(pendingSeen.allowSession, false, "no allow-always for a suggestion");
    assert.equal(posted.length, 1);
    assert.deepEqual(
      posted[0].decision,
      { permission_id: "perm-1", ...expected },
      `${JSON.stringify(answer)} answers ${JSON.stringify(expected)}`,
    );
  }
});
