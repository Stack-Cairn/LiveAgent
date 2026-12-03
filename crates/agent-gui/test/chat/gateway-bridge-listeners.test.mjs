import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebModuleLoader } from "../../../agent-gateway/test/helpers/load-web-module.mjs";

import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

function createHookHarness() {
  const refs = [];
  const effects = [];
  let refIndex = 0;
  let effectIndex = 0;

  const react = {
    useRef(initialValue) {
      const index = refIndex++;
      refs[index] ??= { current: initialValue };
      return refs[index];
    },
    useEffect(effect, deps) {
      const index = effectIndex++;
      const previous = effects[index];
      const changed =
        !previous ||
        deps.length !== previous.deps.length ||
        deps.some((value, depIndex) => value !== previous.deps[depIndex]);
      if (!changed) return;
      previous?.cleanup?.();
      effects[index] = { deps: [...deps], cleanup: effect() };
    },
  };

  return {
    react,
    render(run) {
      refIndex = 0;
      effectIndex = 0;
      run();
    },
    cleanup() {
      for (const effect of effects) {
        effect?.cleanup?.();
      }
    },
  };
}

function createEventTarget() {
  const handlers = new Map();
  return {
    handlers,
    addEventListener(name, handler) {
      const set = handlers.get(name) ?? new Set();
      set.add(handler);
      handlers.set(name, set);
    },
    removeEventListener(name, handler) {
      handlers.get(name)?.delete(handler);
    },
  };
}

async function flushPromises() {
  await Promise.resolve();
  await new Promise((resolve) => setImmediate(resolve));
}

test("gateway bridge listener keeps one worker across renders and handles native wake immediately", async () => {
  const hookHarness = createHookHarness();
  const invokeCalls = [];
  const registrations = [];
  const windowEvents = createEventTarget();
  const documentEvents = createEventTarget();
  let nextTimerId = 1;
  const timers = new Map();

  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = {
    ...windowEvents,
    setInterval(callback) {
      const id = nextTimerId++;
      timers.set(id, callback);
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    setTimeout,
    clearTimeout,
  };
  globalThis.document = {
    ...documentEvents,
    visibilityState: "visible",
  };

  try {
    const loader = createTsModuleLoader({
      mocks: {
        react: hookHarness.react,
        "@tauri-apps/api/core": {
          async invoke(command, payload) {
            invokeCalls.push({ command, payload });
            if (command === "gateway_chat_claim_next") return null;
            return undefined;
          },
        },
        "@tauri-apps/api/event": {
          listen(name, handler) {
            let resolve;
            const promise = new Promise((next) => {
              resolve = next;
            });
            registrations.push({ name, handler, resolve, disposed: false });
            return promise;
          },
        },
        "../../../lib/settings": {
          normalizeChatRuntimeControls(value) {
            return value;
          },
          normalizeSystemToolSelection(value) {
            return Array.isArray(value) ? value : [];
          },
        },
      },
    });
    const { useGatewayBridgeListeners } = loader.loadModule(
      "src/pages/chat/gateway/useGatewayBridgeListeners.ts",
    );

    const currentConversationIdRef = { current: "conversation-1" };
    const ensureGatewayBridgeConversationReadyRef = {
      current: async (id) => id || "conversation-1",
    };
    const sendActionRef = { current: async () => true };
    let firstAbortCalls = 0;
    let secondAbortCalls = 0;
    const stopRequestIds = [];
    const activeStopCalls = [];
    const consumedStopIds = [];
    const baseParams = {
      currentConversationIdRef,
      conversationRuntimeCacheRef: { current: new Map() },
      ensureGatewayBridgeConversationReadyRef,
      sendActionRef,
      queueGatewayBridgeEventForRequest() {},
      shouldQueueGatewayChatRequest() {
        return false;
      },
      async enqueueGatewayChatRequest() {
        return false;
      },
      isConversationRunning() {
        return false;
      },
      getConversationAbortController() {
        return { abort: () => firstAbortCalls++ };
      },
      requestConversationStop(conversationId) {
        stopRequestIds.push(conversationId);
      },
      requestActiveConversationStop(conversationId, options) {
        activeStopCalls.push({ conversationId, options });
        return true;
      },
      consumeConversationStop(conversationId) {
        consumedStopIds.push(conversationId);
        return true;
      },
    };

    hookHarness.render(() => useGatewayBridgeListeners(baseParams));

    assert.ok(
      invokeCalls.some((call) => call.command === "gateway_chat_claim_next"),
      "the inbox must drain before async listen registration resolves",
    );
    assert.equal(registrations.length, 6);
    assert.ok(
      registrations.some((entry) => entry.name === "gateway:composer-action-requested"),
      "the composer action listener must be registered",
    );
    assert.ok(registrations.some((entry) => entry.name === "gateway:chat-runtime-wake"));
    assert.ok(
      registrations.some((entry) => entry.name === "gateway:clarify-turn-requested"),
      "the clarify turn listener must be registered",
    );

    for (const registration of registrations) {
      registration.resolve(() => {
        registration.disposed = true;
      });
    }
    await flushPromises();

    const runtimeHeartbeatsBeforeRender = invokeCalls.filter(
      (call) => call.command === "gateway_chat_runtime_heartbeat",
    );
    assert.ok(runtimeHeartbeatsBeforeRender.length > 0);
    const workerId = runtimeHeartbeatsBeforeRender[0].payload.worker_id;

    hookHarness.render(() =>
      useGatewayBridgeListeners({
        ...baseParams,
        shouldQueueGatewayChatRequest() {
          return true;
        },
        async enqueueGatewayChatRequest() {
          return true;
        },
        getConversationAbortController() {
          return { abort: () => secondAbortCalls++ };
        },
      }),
    );

    assert.equal(registrations.length, 6, "callback identity changes must not remount listeners");
    assert.ok(registrations.every((entry) => entry.disposed === false));

    const claimsBeforeWake = invokeCalls.filter(
      (call) => call.command === "gateway_chat_claim_next",
    ).length;
    registrations.find((entry) => entry.name === "gateway:chat-runtime-wake").handler({
      payload: { reason: "prepare" },
    });
    await flushPromises();
    const claimsAfterWake = invokeCalls.filter(
      (call) => call.command === "gateway_chat_claim_next",
    ).length;
    assert.ok(claimsAfterWake > claimsBeforeWake);

    registrations.find((entry) => entry.name === "gateway:chat-cancel").handler({
      payload: { requestId: "request-1", conversationId: "conversation-1" },
    });
    assert.equal(firstAbortCalls, 0);
    assert.equal(secondAbortCalls, 1, "listeners must dispatch through the latest callback refs");
    assert.deepEqual(stopRequestIds, ["conversation-1"]);
    assert.deepEqual(activeStopCalls, [
      { conversationId: "conversation-1", options: { force: false } },
    ]);
    assert.deepEqual(
      consumedStopIds,
      [],
      "a cancel with a live controller must keep the stop intent for the run to consume",
    );

    // A cancel that finds nothing to stop must consume its own stop intent —
    // a leftover flag would silently swallow the conversation's next send.
    hookHarness.render(() =>
      useGatewayBridgeListeners({
        ...baseParams,
        getConversationAbortController() {
          return null;
        },
        requestActiveConversationStop(conversationId, options) {
          activeStopCalls.push({ conversationId, options });
          return false;
        },
      }),
    );
    registrations.find((entry) => entry.name === "gateway:chat-cancel").handler({
      payload: { requestId: "request-9", conversationId: "conversation-9" },
    });
    assert.deepEqual(stopRequestIds, ["conversation-1", "conversation-9"]);
    assert.deepEqual(consumedStopIds, ["conversation-9"]);

    const runtimeWorkerIds = invokeCalls
      .filter((call) => call.command === "gateway_chat_runtime_heartbeat")
      .map((call) => call.payload.worker_id);
    assert.ok(runtimeWorkerIds.every((candidate) => candidate === workerId));

    hookHarness.cleanup();
    const finalHeartbeat = invokeCalls
      .filter((call) => call.command === "gateway_chat_runtime_heartbeat")
      .at(-1);
    assert.equal(finalHeartbeat.payload.worker_id, workerId);
    assert.equal(finalHeartbeat.payload.state, "suspended");
    assert.ok(registrations.every((entry) => entry.disposed === true));
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

test("gateway bridge forwards sandboxOffline on a directly claimed agent turn", async () => {
  const hookHarness = createHookHarness();
  const invokeCalls = [];
  const sendCalls = [];
  const windowEvents = createEventTarget();
  const documentEvents = createEventTarget();
  let nextTimerId = 1;
  const timers = new Map();
  const claimed = {
    requestId: "request-sandbox-direct",
    clientRequestId: "client-sandbox-direct",
    conversationId: "conversation-sandbox-direct",
    state: "claimed",
    attempt: 1,
    leaseMs: 15_000,
    request: {
      requestId: "request-sandbox-direct",
      clientRequestId: "client-sandbox-direct",
      conversationId: "conversation-sandbox-direct",
      message:
        "compare [conversation: Earlier investigation](conversation:conversation-source)",
      referencedConversations: [
        {
          id: "conversation-source",
          title: "Earlier investigation",
          cwd: "/workspace/source",
          updatedAt: 1772000000000,
        },
      ],
      executionMode: "tools",
      workdir: "/workspace/project",
      commandSafetyMode: "sandboxOffline",
      queuePolicy: "auto",
    },
  };
  const claims = [claimed, null];

  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = {
    ...windowEvents,
    setInterval(callback) {
      const id = nextTimerId++;
      timers.set(id, callback);
      return id;
    },
    clearInterval(id) {
      timers.delete(id);
    },
    setTimeout,
    clearTimeout,
  };
  globalThis.document = {
    ...documentEvents,
    visibilityState: "visible",
  };

  try {
    const registry = globalThis.__LIVEAGENT_GATEWAY_BRIDGE_REQUESTS__;
    registry?.activeRequests?.clear();
    registry?.pendingRequestIds?.clear();
    registry?.pendingClientRequestIds?.clear();
    registry?.pendingConversationIds?.clear();

    const loader = createTsModuleLoader({
      mocks: {
        react: hookHarness.react,
        "@tauri-apps/api/core": {
          async invoke(command, payload) {
            invokeCalls.push({ command, payload });
            if (command === "gateway_chat_claim_next") {
              return claims.shift() ?? null;
            }
            return undefined;
          },
        },
        "@tauri-apps/api/event": {
          async listen() {
            return () => undefined;
          },
        },
        "../../../lib/settings": {
          normalizeChatRuntimeControls(value) {
            return value;
          },
        },
      },
    });
    const { useGatewayBridgeListeners } = loader.loadModule(
      "src/pages/chat/gateway/useGatewayBridgeListeners.ts",
    );

    hookHarness.render(() =>
      useGatewayBridgeListeners({
        currentConversationIdRef: { current: "conversation-sandbox-direct" },
        conversationRuntimeCacheRef: { current: new Map() },
        ensureGatewayBridgeConversationReadyRef: {
          current: async (conversationId) => conversationId,
        },
        sendActionRef: {
          current: async (overrides) => {
            sendCalls.push(overrides);
            return true;
          },
        },
        queueGatewayBridgeEventForRequest() {},
        shouldQueueGatewayChatRequest() {
          return false;
        },
        async enqueueGatewayChatRequest() {
          return false;
        },
        isConversationRunning() {
          return false;
        },
        getConversationAbortController() {
          return null;
        },
        requestConversationStop() {
          return false;
        },
        requestActiveConversationStop() {
          return false;
        },
        consumeConversationStop() {
          return false;
        },
      }),
    );

    for (let attempt = 0; attempt < 8 && sendCalls.length === 0; attempt += 1) {
      await flushPromises();
    }

    assert.equal(sendCalls.length, 1);
    const overrides = sendCalls[0];
    assert.equal(overrides.commandSafetyModeOverride, "sandboxOffline");
    assert.equal(
      overrides.gatewayBridgeRequestOverride.commandSafetyModeOverride,
      "sandboxOffline",
    );
    assert.equal(overrides.executionModeOverride, "tools");
    assert.equal(overrides.gatewayBridgeRequestOverride.clientRequestId, "client-sandbox-direct");
    assert.equal(overrides.workdirOverride, "/workspace/project");
    assert.deepEqual(overrides.composerDraftOverride.conversationMentions, [
      {
        id: "conversation-source",
        title: "Earlier investigation",
        cwd: "/workspace/source",
        updatedAt: 1772000000000,
      },
    ]);
    assert.equal(overrides.composerDraftOverride.segments[1].type, "conversationMention");
    assert.ok(
      invokeCalls.some((call) => call.command === "gateway_chat_complete"),
      "the directly claimed request should complete after the sandbox mode is forwarded",
    );
    hookHarness.cleanup();
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
});

async function runGatewayListenerScenario({ claims, onListen, kbrainMocks = {}, sendAction }) {
  const hookHarness = createHookHarness();
  const invokeCalls = [];
  const sendCalls = [];
  const listeners = new Map();
  const windowEvents = createEventTarget();
  const documentEvents = createEventTarget();
  const previousWindow = globalThis.window;
  const previousDocument = globalThis.document;
  globalThis.window = {
    ...windowEvents,
    setInterval() {
      return 1;
    },
    clearInterval() {},
    setTimeout,
    clearTimeout,
  };
  globalThis.document = { ...documentEvents, visibilityState: "visible" };
  const registry = globalThis.__LIVEAGENT_GATEWAY_BRIDGE_REQUESTS__;
  registry?.activeRequests?.clear();
  registry?.pendingRequestIds?.clear();
  registry?.pendingClientRequestIds?.clear();
  registry?.pendingConversationIds?.clear();
  try {
    const loader = createTsModuleLoader({
      mocks: {
        react: hookHarness.react,
        "@tauri-apps/api/core": {
          async invoke(command, payload) {
            invokeCalls.push({ command, payload });
            if (command === "gateway_chat_claim_next") return claims.shift() ?? null;
            if (command === "gateway_commit_chat_checkpoint") return { durablyPersisted: true };
            return undefined;
          },
        },
        "@tauri-apps/api/event": {
          async listen(name, handler) {
            listeners.set(name, handler);
            return () => undefined;
          },
        },
        "../../../lib/settings": {
          normalizeChatRuntimeControls(value) {
            return value;
          },
        },
        ...kbrainMocks,
      },
    });
    const { useGatewayBridgeListeners } = loader.loadModule(
      "src/pages/chat/gateway/useGatewayBridgeListeners.ts",
    );
    hookHarness.render(() =>
      useGatewayBridgeListeners({
        currentConversationIdRef: { current: "conversation-1" },
        conversationRuntimeCacheRef: { current: new Map() },
        ensureGatewayBridgeConversationReadyRef: { current: async (id) => id },
        sendActionRef: {
          current: async (overrides) => {
            sendCalls.push(overrides);
            return sendAction ? sendAction(overrides) : true;
          },
        },
        queueGatewayBridgeEventForRequest() {},
        shouldQueueGatewayChatRequest: () => false,
        enqueueGatewayChatRequest: async () => false,
        isConversationRunning: () => false,
        getConversationAbortController: () => null,
        requestConversationStop: () => false,
        requestActiveConversationStop: () => false,
        consumeConversationStop: () => false,
      }),
    );
    for (let attempt = 0; attempt < 8; attempt += 1) await flushPromises();
    await onListen?.(listeners);
    for (let attempt = 0; attempt < 4; attempt += 1) await flushPromises();
    hookHarness.cleanup();
    return { invokeCalls, sendCalls, loader };
  } finally {
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    if (previousDocument === undefined) delete globalThis.document;
    else globalThis.document = previousDocument;
  }
}

function claimedChat(id, request) {
  return {
    requestId: id,
    clientRequestId: `client-${id}`,
    conversationId: "conversation-1",
    state: "claimed",
    attempt: 1,
    leaseMs: 15_000,
    request: {
      requestId: id,
      clientRequestId: `client-${id}`,
      conversationId: "conversation-1",
      queuePolicy: "auto",
      ...request,
    },
  };
}

test("gateway bridge forwards WebUI goal and prompt commands to sendChat", async () => {
  const { sendCalls, invokeCalls } = await runGatewayListenerScenario({
    claims: [
      claimedChat("goal-set", { message: "/goal ship it", goalAction: "set", goalText: "ship it" }),
    ],
  });
  assert.equal(sendCalls.length, 1);
  assert.deepEqual(sendCalls[0].composerCommand, { kind: "goal", action: "set", goal: "ship it" });
  assert.equal(sendCalls[0].textOverride, "/goal ship it");
  assert.ok(invokeCalls.some((call) => call.command === "gateway_chat_complete"));

  const prompt = await runGatewayListenerScenario({
    claims: [claimedChat("prompt", { message: "/review main", promptCommand: true })],
  });
  assert.deepEqual(prompt.sendCalls[0].composerCommand, { kind: "prompt" });

  const plain = await runGatewayListenerScenario({
    claims: [claimedChat("plain", { message: "hello" })],
  });
  assert.equal(plain.sendCalls[0].composerCommand, undefined);
});

test("gateway bridge rejects contradictory composer commands instead of sending raw text", async () => {
  const { sendCalls, invokeCalls } = await runGatewayListenerScenario({
    claims: [claimedChat("goal-bad", { message: "/goal", goalAction: "set", goalText: "  " })],
  });
  assert.equal(sendCalls.length, 0);
  const failed = invokeCalls.find((call) => call.command === "gateway_chat_fail");
  assert.equal(failed?.payload.error_code, "invalid_chat_command");
});

test("gateway bridge reports the send path's own reason when the desktop refuses a turn", async () => {
  const { invokeCalls } = await runGatewayListenerScenario({
    claims: [claimedChat("model-drift", { message: "hello" })],
    sendAction(overrides) {
      overrides.gatewayBridgeRequestOverride.rejection = {
        errorCode: "model_config_provider_type_mismatch",
        message: "provider type differs",
      };
      return false;
    },
  });
  const failed = invokeCalls.filter((call) => call.command === "gateway_chat_fail");
  assert.equal(failed.length, 1);
  assert.equal(failed[0].payload.error_code, "model_config_provider_type_mismatch");
  assert.equal(failed[0].payload.message, "provider type differs");
  assert.equal(failed[0].payload.terminal, true);
  assert.equal(
    invokeCalls.some((call) => call.command === "gateway_chat_complete"),
    false,
  );

  const generic = await runGatewayListenerScenario({
    claims: [claimedChat("no-reason", { message: "hello" })],
    sendAction: () => false,
  });
  const genericFail = generic.invokeCalls.find((call) => call.command === "gateway_chat_fail");
  assert.equal(genericFail?.payload.error_code, "desktop_runtime_rejected");
});

function recoveredRoleClaim() {
  const claimed = claimedChat("gateway-run", {
    roleId: "reviewer",
    conversationId: "",
    message: "review this",
  });
  claimed.draftConversationId = "original-draft";
  claimed.rolePost = JSON.stringify({
    scope: "http://127.0.0.1:47321",
    sessionId: "backend-session",
    endpoint: "runs",
    clientRequestId: claimed.clientRequestId,
    body: JSON.stringify({ client_request_id: claimed.clientRequestId, prompt: "review this" }),
  });
  return claimed;
}

test("recovered role draft keeps authoritative refusals unbound and typed", async (t) => {
  for (const [status, body, expected] of [
    [400, { error: "Role disabled", errorCode: "session_role_unavailable" }, "session_role_unavailable"],
    [409, { error: "session already has a running turn" }, "conversation_busy"],
    [422, { error: "invalid run options" }, "desktop_runtime_rejected"],
    [503, { error: "temporarily unavailable" }, null],
  ]) {
    await t.test(String(status), async (t) => {
      const claimed = recoveredRoleClaim();
      const methods = [];
      t.mock.method(globalThis, "fetch", async (url, init) => {
        assert.equal(new URL(url).pathname, "/v1/sessions/backend-session/runs");
        methods.push(init.method ?? "GET");
        if (init.method !== "POST") return Response.json({}, { status: 404 });
        assert.equal(init.body, JSON.parse(claimed.rolePost).body);
        return Response.json(body, { status });
      });
      const { invokeCalls, sendCalls } = await runGatewayListenerScenario({ claims: [claimed] });
      assert.deepEqual(methods, ["GET", "POST"]);
      assert.equal(sendCalls.length, 0);
      const acceptedCommands = [
        "gateway_chat_mark_local_started", "gateway_chat_complete", "gateway_commit_chat_checkpoint",
      ];
      assert.equal(invokeCalls.some(({ command }) => acceptedCommands.includes(command)), false);
      const failures = invokeCalls.filter(({ command }) => command === "gateway_chat_fail");
      assert.equal(failures.length, expected ? 1 : 0);
      if (expected) {
        assert.equal(failures[0].payload.error_code, expected);
        assert.equal(failures[0].payload.message, body.error);
        assert.equal(failures[0].payload.conversation_id, undefined);
        assert.equal(failures[0].payload.terminal, true);
      }
    });
  }
});

test("recovered role terminal restores the original transcript for a browser that missed the run", async (t) => {
  const claimed = recoveredRoleClaim();
  const session = {
    id: "backend-session", title: "Review", model: { provider: "fixture", model: "model" },
    message_count: 2, revision: "rev-2", last_seq: 2,
    messages: [
      { id: "u1", role: "user", content: [{ type: "text", text: "review this" }] },
      { id: "a1", role: "assistant", content: [{ type: "text", text: "original review" }] },
    ],
  };
  const receipt = {
    version: "kbrain.agent.v1", conversation_id: session.id, run_id: "original-run", accepted_seq: 1,
  };
  const requests = [];
  t.mock.method(globalThis, "fetch", async (input, init) => {
    const url = new URL(input);
    requests.push([init.method ?? "GET", url.pathname, url.searchParams]);
    if (url.pathname.endsWith("/runs")) return Response.json(receipt);
    if (url.pathname.endsWith("/events")) {
      const terminal = { ...receipt, type: "run.completed", seq: 2, payload: {} };
      return new Response(`data: ${JSON.stringify(terminal)}\n\n`, {
        headers: { "Content-Type": "text/event-stream" },
      });
    }
    if (url.pathname.endsWith("/history")) {
      return Response.json({
        session, revision: session.revision, oldest_offset: 0, has_more_before: false, total_message_count: 2,
      });
    }
    assert.fail(url.pathname);
  });
  const { invokeCalls, sendCalls, loader } = await runGatewayListenerScenario({
    claims: [claimed],
    kbrainMocks: {
      [fileURLToPath(new URL("../../src/lib/host.ts", import.meta.url))]: {
        ...createTsModuleLoader().loadModule("src/lib/host.ts"),
        isTauriHost: () => true,
        isKBrainBrowserHost: () => false,
      },
    },
  });
  assert.equal(sendCalls.length, 0);
  const checkpoint = invokeCalls.find(({ command }) => command === "gateway_commit_chat_checkpoint")
    ?.payload.input;
  assert.equal(checkpoint?.conversationId, claimed.draftConversationId);
  assert.equal(checkpoint.runId, claimed.requestId);
  assert.equal(checkpoint.state, "completed");
  const completed = invokeCalls.find(({ command }) => command === "gateway_chat_complete");
  assert.equal(completed?.payload.conversation_id, claimed.draftConversationId);

  const browser = createWebModuleLoader({
    rootDir: fileURLToPath(new URL("../../../agent-gateway/web/", import.meta.url)),
  });
  const store = browser.loadModule("src/lib/chat/transcript/transcriptStore.ts").createTranscriptStore();
  const event = { conversation_id: checkpoint.conversationId, run_id: checkpoint.runId };
  store.applyEvent({
    ...event, type: "run_content_snapshot", seq: 1, revision: checkpoint.revision,
    entries_json: checkpoint.entriesJson, content_complete: checkpoint.contentComplete,
    history_required: checkpoint.historyRequired,
  });
  store.applyEvent({ ...event, type: "run_finished", seq: 2, status: checkpoint.state });
  store.flush();
  assert.equal(store.getSnapshot().needsHistoryRefresh, true);
  const { runGatewayHistoryAction } = loader.loadModule("src/pages/chat/gateway/gatewayHistoryActions.ts");
  const read = await runGatewayHistoryAction({ action: "get", conversationId: checkpoint.conversationId });
  const entries = browser.loadModule("src/lib/chatUi.ts").parseHistoryMessagesJson(read.messagesJson);
  store.applyHistorySnapshot(entries, { mode: "enrich" });
  store.flush();
  const snapshot = store.getSnapshot();
  assert.equal(read.conversation.id, claimed.draftConversationId);
  assert.deepEqual(snapshot.rows.map((row) => row.kind), ["user", "assistant"]);
  assert.equal(snapshot.rows[0].text, "review this");
  assert.equal(snapshot.rows[1].rounds[0].blocks[0].text, "original review");
  assert.equal(snapshot.activeRun, null);
  assert.equal(snapshot.needsHistoryRefresh, false);
  assert.deepEqual(requests.map(([method, path]) => [method, path]), [
    ["GET", "/v1/sessions/backend-session/runs"],
    ["GET", "/v1/sessions/backend-session/events"],
    ["GET", "/v1/sessions/backend-session/history"],
  ]);
  assert.equal(requests[0][2].get("client_request_id"), claimed.clientRequestId);
  assert.equal(requests[1][2].get("after_seq"), "1");
});

test("gateway composer action listener runs /loop create and responds once", async () => {
  const kbrainCalls = [];
  const { invokeCalls } = await runGatewayListenerScenario({
    claims: [],
    kbrainMocks: {
      "../../../lib/host": {
        isKBrainBackendEnabled: () => true,
        isTauriHost: () => true,
      },
      "../../../lib/kbrain/client": {
        createKBrainClient: () => ({
          async createLoop(sessionId, input) {
            kbrainCalls.push({ sessionId, input });
            return { id: "loop-1", ...input, enabled: true };
          },
        }),
      },
      "../../../lib/kbrain/mapping": {
        getKBrainSessionId: (conversationId) =>
          conversationId === "conversation-1" ? "kb-session-1" : undefined,
      },
      "../../../lib/kbrain/goalStore": { publishGoalState() {} },
    },
    async onListen(listeners) {
      const handler = listeners.get("gateway:composer-action-requested");
      assert.ok(handler, "composer action listener registered");
      await handler({
        payload: {
          requestId: "action-1",
          kind: "loop",
          conversationId: "conversation-1",
          action: "create",
          cron: "0 */10 * * * *",
          interval: "10m",
          prompt: "check the build",
          reasoning: "",
          loopId: "",
        },
      });
    },
  });
  assert.deepEqual(kbrainCalls, [
    {
      sessionId: "kb-session-1",
      input: { cron: "0 */10 * * * *", interval: "10m", prompt: "check the build" },
    },
  ]);
  const responds = invokeCalls.filter((call) => call.command === "gateway_composer_action_respond");
  assert.equal(responds.length, 1);
  assert.equal(responds[0].payload.input.requestId, "action-1");
  assert.equal(responds[0].payload.input.errorMessage, undefined);
  assert.equal(responds[0].payload.input.result.loops[0].id, "loop-1");
});
