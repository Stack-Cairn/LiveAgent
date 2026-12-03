// Following K-brain runs the desktop did not start (a child session's task, a run kept across
// a restart): the session maps to its conversation, the history loads without switching to it,
// the follow-only turn attaches instead of sending a prompt, a run is followed once, a local
// turn is left alone, and a run K-brain no longer runs only reconciles the history.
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

const loader = createTsModuleLoader();
const mapping = loader.loadModule("src/lib/kbrain/mapping.ts");
const follow = loader.loadModule("src/pages/chat/childSessions/followRun.ts");
const { parseStartSessionResult } = loader.loadModule("@liveagent/ui/lib/chat/startSession.ts");

let nextSession = 0;
const freshSession = () => `kb-session-${++nextSession}`;

function fakeHost(overrides = {}) {
  const calls = { loaded: [], followed: [], lookups: [] };
  const running = new Set();
  const host = {
    isRunning: (id) => running.has(id),
    load: async (id) => {
      calls.loaded.push(id);
      return id;
    },
    follow: async (id, requestId) => {
      calls.followed.push([id, requestId]);
      // The send pipeline marks the conversation running for the whole turn.
      running.add(id);
      await new Promise((resolve) => setTimeout(resolve, 5));
      running.delete(id);
      return true;
    },
    runIsActive: async (sessionId, requestId) => {
      calls.lookups.push([sessionId, requestId]);
      return true;
    },
    ...overrides,
  };
  return { host, calls, running };
}

test("a run maps its session to a conversation, loads it and follows the request", async () => {
  const sessionId = freshSession();
  const { host, calls } = fakeHost();
  const outcome = await follow.followKBrainRun(
    { kbrainSessionId: ` ${sessionId} `, clientRequestId: ` child-${sessionId}-task ` },
    host,
  );
  assert.equal(outcome, "followed");
  const conversationId = mapping.getKBrainConversationId(sessionId);
  assert.ok(conversationId, "the session now has a local conversation");
  assert.deepEqual(calls.loaded, [conversationId]);
  assert.deepEqual(calls.followed, [[conversationId, `child-${sessionId}-task`]]);
  assert.deepEqual(calls.lookups, [[sessionId, `child-${sessionId}-task`]]);
});

test("an already mapped session keeps its conversation", async () => {
  const sessionId = freshSession();
  mapping.setKBrainSessionId("existing-conversation", sessionId);
  const { host, calls } = fakeHost();
  await follow.followKBrainRun({ kbrainSessionId: sessionId, clientRequestId: "req-1" }, host);
  assert.deepEqual(calls.followed, [["existing-conversation", "req-1"]]);
});

test("the same run is followed once, while running and after it ended", async () => {
  const sessionId = freshSession();
  const { host, calls } = fakeHost();
  const input = { kbrainSessionId: sessionId, clientRequestId: "req-dup" };
  const [first, second] = await Promise.all([
    follow.followKBrainRun(input, host),
    follow.followKBrainRun(input, host),
  ]);
  assert.deepEqual([first, second].sort(), ["duplicate", "followed"]);
  assert.equal(await follow.followKBrainRun(input, host), "duplicate");
  assert.equal(calls.followed.length, 1);
  // Another request of the same session is a different run.
  assert.equal(
    await follow.followKBrainRun({ kbrainSessionId: sessionId, clientRequestId: "req-next" }, host),
    "followed",
  );
});

test("a conversation with a turn of its own here is left alone", async () => {
  const sessionId = freshSession();
  mapping.setKBrainSessionId("busy-conversation", sessionId);
  const { host, calls, running } = fakeHost();
  running.add("busy-conversation");
  assert.equal(
    await follow.followKBrainRun({ kbrainSessionId: sessionId, clientRequestId: "req-busy" }, host),
    "busy",
  );
  assert.deepEqual(calls.loaded, []);
  assert.deepEqual(calls.followed, []);
  // Not remembered: once the local turn ended the run can still be followed.
  running.clear();
  assert.equal(
    await follow.followKBrainRun({ kbrainSessionId: sessionId, clientRequestId: "req-busy" }, host),
    "followed",
  );
});

test("a run K-brain no longer runs reconciles the history once and is not retried", async () => {
  const sessionId = freshSession();
  const { host, calls } = fakeHost({ runIsActive: async () => false });
  const input = { kbrainSessionId: sessionId, clientRequestId: "req-gone" };
  assert.equal(await follow.followKBrainRun(input, host), "ended");
  assert.equal(calls.loaded.length, 1, "the history is read again once");
  assert.deepEqual(calls.followed, []);
  assert.equal(await follow.followKBrainRun(input, host), "duplicate");
  assert.equal(calls.loaded.length, 1);
});

test("a failed load is reported and the run can be followed on the next sync", async () => {
  const sessionId = freshSession();
  let fail = true;
  const { host, calls } = fakeHost({
    load: async (id) => {
      if (fail) throw new Error("history read failed");
      calls.loaded.push(id);
      return id;
    },
  });
  const input = { kbrainSessionId: sessionId, clientRequestId: "req-retry" };
  const warn = console.warn;
  console.warn = () => {};
  try {
    assert.equal(await follow.followKBrainRun(input, host), "failed");
  } finally {
    console.warn = warn;
  }
  fail = false;
  assert.equal(await follow.followKBrainRun(input, host), "followed");
  assert.equal(calls.followed.length, 1);
});

test("a refused follow releases the active run for the next sync", async () => {
  const input = { kbrainSessionId: freshSession(), clientRequestId: "req-refused" };
  let attempts = 0;
  const { host } = fakeHost({ follow: async () => ++attempts > 1 });
  const first = follow.followKBrainRun(input, host);
  assert.equal(await follow.followKBrainRun(input, host), "duplicate");
  assert.equal(await first, "failed");
  assert.equal(await follow.followKBrainRun(input, host), "followed");
  assert.equal(await follow.followKBrainRun(input, host), "duplicate");
  assert.equal(attempts, 2);
});

test("an ended run retries history reconciliation after a failed load", async () => {
  const input = { kbrainSessionId: freshSession(), clientRequestId: "req-ended" };
  let loads = 0;
  const { host, calls } = fakeHost({
    runIsActive: async () => false,
    load: async (id) => {
      if (++loads === 1) throw new Error("history read failed");
      return id;
    },
  });
  assert.equal(await follow.followKBrainRun(input, host), "failed");
  assert.equal(await follow.followKBrainRun(input, host), "ended");
  assert.equal(await follow.followKBrainRun(input, host), "duplicate");
  assert.equal(loads, 2);
  assert.deepEqual(calls.followed, []);
});

test("without a host, or without identities, nothing is followed", async () => {
  follow.setFollowRunHost(null);
  assert.equal(
    await follow.followKBrainRun({ kbrainSessionId: "s", clientRequestId: "r" }),
    "unavailable",
  );
  const { host } = fakeHost();
  assert.equal(
    await follow.followKBrainRun({ kbrainSessionId: " ", clientRequestId: "r" }, host),
    "unavailable",
  );
});

test("a StartSession result that started a child follows its first turn", async () => {
  const sessionId = freshSession();
  const { host, calls } = fakeHost();
  follow.setFollowRunHost(host);
  try {
    const text = JSON.stringify({
      session_id: sessionId,
      title: "Find typos",
      status: "started",
      client_request_id: `child-${sessionId}-task`,
      run_id: "run-9",
    });
    follow.followStartedChildSession({ content: [{ type: "text", text }] });
    // Declining, doing it here and failures are plain text: nothing to follow.
    follow.followStartedChildSession({
      content: [{ type: "text", text: "The user declined this child session." }],
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(
      calls.followed.map(([, requestId]) => requestId),
      [`child-${sessionId}-task`],
    );
  } finally {
    follow.setFollowRunHost(null);
  }
});

test("the StartSession result parser reads only started children", () => {
  assert.deepEqual(
    parseStartSessionResult(
      ' {"session_id":" s1 ","title":"T","status":"started","client_request_id":"child-s1-task","run_id":"r"} ',
    ),
    { sessionId: "s1", title: "T", clientRequestId: "child-s1-task", runId: "r" },
  );
  assert.equal(parseStartSessionResult("The user wants this handled in the current conversation"), null);
  assert.equal(parseStartSessionResult('{"session_id":"s1","status":"failed"}'), null);
  assert.equal(parseStartSessionResult('{"status":"started","client_request_id":"x"}'), null);
  assert.equal(parseStartSessionResult("{not json"), null);
});

function sse(events) {
  return new Response(
    new ReadableStream({
      start(controller) {
        for (const event of events) {
          controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
        }
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

test("the follow-only turn attaches to the run instead of sending a prompt", async () => {
  const turnLoader = createTsModuleLoader({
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
        getConfiguredKBrainConnection: () => ({ baseUrl: "http://follow.test" }),
        resolveKBrainClientOptions: (options) => ({
          ...options,
          baseUrl: options.baseUrl ?? "http://follow.test",
        }),
        getKBrainRuntimeConnection: () => undefined,
      },
    },
  });
  const turnMapping = turnLoader.loadModule("src/lib/kbrain/mapping.ts");
  const { runKBrainConversationTurn } = turnLoader.loadModule(
    "src/pages/chat/turns/runKBrainConversationTurn.ts",
  );
  turnMapping.setKBrainSessionId("child-conversation", "kb-child");
  const requests = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const parsed = new URL(url);
    requests.push(`${init.method ?? "GET"} ${parsed.pathname}${parsed.search}`);
    if (parsed.pathname === "/v1/health") {
      return Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities: {} });
    }
    if (parsed.pathname === "/v1/sessions/kb-child/runs" && (init.method ?? "GET") === "GET") {
      return Response.json({
        version: "kbrain.agent.v1",
        conversation_id: "kb-child",
        run_id: "run-child",
        accepted_seq: 4,
      });
    }
    if (parsed.pathname.endsWith("/events")) {
      const base = { version: "kbrain.agent.v1", conversation_id: "kb-child", run_id: "run-child" };
      return sse([
        { ...base, seq: 5, type: "assistant.text.delta", payload: { text: "Found 2 typos." } },
        { ...base, seq: 6, type: "run.completed", payload: {} },
      ]);
    }
    throw new Error(`unexpected ${init.method ?? "GET"} ${url}`);
  };
  let applied = 0;
  try {
    await runKBrainConversationTurn({
      conversationId: "child-conversation",
      sessionId: "child-conversation",
      followClientRequestId: "child-kb-child-task",
      effectiveWorkdir: "/w",
      runtime: {},
      selectedModel: { customProviderId: "p", model: "m" },
      providerId: "fixture",
      model: "m",
      cancellation: { userStop: new AbortController() },
      // The loaded history ends with the delegated task; the follow must not resend it.
      buildPreparedContext: () => ({ messages: [{ role: "user", content: "Find the typos" }] }),
      getNextConversationState: () => ({
        segments: [{ messages: [{ role: "user", id: "task-1", content: "Find the typos" }] }],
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
      applyConversationState: () => {
        applied += 1;
      },
      freezeGatewayFinalProjection() {},
      settleLiveTranscript() {},
      persistConversationWithHistorySync: async () => true,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
  assert.ok(
    requests.includes("GET /v1/sessions/kb-child/runs?client_request_id=child-kb-child-task"),
    requests.join("\n"),
  );
  assert.equal(
    requests.some((request) => request.startsWith("POST")),
    false,
    `no run or session is created: ${requests.join(", ")}`,
  );
  assert.ok(applied > 0, "the turn ends by applying the reconciled history");
});
