import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";

import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

test("conversation title job disables thinking, caching, and native web search", async () => {
  const rootLoader = createTsModuleLoader();
  const llmModulePath = rootLoader.resolveLocal("src/lib/providers/llm.ts");
  let capturedParams = null;
  const llmMock = {
    assistantMessageToText: (assistant) => assistant.text,
    streamAssistantMessage: async (params) => {
      capturedParams = params;
      params.onTextDelta("Fast title");
      return { text: "Fast title" };
    },
    toModelValue: (customProviderId, model) => `${customProviderId}::${model}`,
  };
  const loader = createTsModuleLoader({
    mocks: {
      "../../../lib/providers/llm": llmMock,
      [llmModulePath]: llmMock,
    },
  });
  const { buildConversationTitleRuntime, startConversationTitleJob } = loader.loadModule(
    "src/pages/chat/runtime/conversationTitleJob.ts",
  );
  const runtime = {
    baseUrl: "https://example.test",
    apiKey: "secret",
    requestFormat: "openai-responses",
    reasoning: "xhigh",
    promptCachingEnabled: true,
    nativeWebSearchEnabled: true,
    modelConfig: { id: "gpt-5", reasoning: true },
  };

  assert.deepEqual(buildConversationTitleRuntime(runtime), {
    ...runtime,
    reasoning: "off",
    promptCachingEnabled: false,
    nativeWebSearchEnabled: false,
  });

  const historyItemsById = new Map([
    [
      "conversation-1",
      {
        id: "conversation-1",
        title: "新会话",
        updatedAt: 1,
        isPending: true,
      },
    ],
  ]);
  const sidebarStore = {
    peek: (conversationId) => historyItemsById.get(conversationId),
    upsertLocal: (conversation) => {
      historyItemsById.set(conversation.id, conversation);
    },
  };
  const titleJobRef = { current: null };
  const forwardedTitles = [];

  const title = await startConversationTitleJob({
    providerId: "codex",
    model: "gpt-5",
    runtime,
    signal: new AbortController().signal,
    conversationId: "conversation-1",
    titleSourceText: "Please build a fast settings drawer.",
    content: "Please build a fast settings drawer.",
    locale: "en-US",
    sidebarStore,
    titleJobRef,
    gatewayBridgeEvents: {
      queueTitle: (nextTitle) => forwardedTitles.push(nextTitle),
    },
  });

  assert.equal(title, "Fast title");
  assert.equal(runtime.reasoning, "xhigh");
  assert.equal(runtime.promptCachingEnabled, true);
  assert.equal(runtime.nativeWebSearchEnabled, true);
  assert.equal(capturedParams.runtime.reasoning, "off");
  assert.equal(capturedParams.runtime.promptCachingEnabled, false);
  assert.equal(capturedParams.runtime.nativeWebSearchEnabled, false);
  assert.equal(capturedParams.nativeWebSearch, false);
  assert.equal(capturedParams.cacheRetention, "none");
  assert.equal(historyItemsById.get("conversation-1").title, "Fast title");
  assert.equal(forwardedTitles[0], "Fast title");
  // The requested locale must reach the model, not just the prompt builders.
  assert.match(capturedParams.context.systemPrompt, /concise conversation titles/i);
  assert.match(capturedParams.context.messages[0].content, /within 10 words/i);

  historyItemsById.set("conversation-1", {
    id: "conversation-1",
    title: "新会话",
    updatedAt: 1,
    isPending: true,
  });
  await startConversationTitleJob({
    providerId: "codex",
    model: "gpt-5",
    runtime,
    signal: new AbortController().signal,
    conversationId: "conversation-1",
    titleSourceText: "请帮我做一个很快的设置抽屉。",
    content: "请帮我做一个很快的设置抽屉。",
    locale: "zh-CN",
    sidebarStore,
    titleJobRef,
    gatewayBridgeEvents: {
      queueTitle: (nextTitle) => forwardedTitles.push(nextTitle),
    },
  });

  assert.match(capturedParams.context.systemPrompt, /简体中文/);
  assert.match(capturedParams.context.messages[0].content, /简体中文标题/);
});


async function withTitleHttpFixture(t, callback) {
  const requests = [];
  const model = { provider: "provider-1", model: "gpt-5" };
  const session = {
    id: "backend-conversation",
    title: "Original backend title",
    model,
    created_at: "2026-09-28T00:00:00Z",
    updated_at: "2026-09-28T00:01:00Z",
    message_count: 1,
    messages: [],
    tasks: [],
    last_seq: 1,
  };
  let respondToTitle;
  const titleRequested = new Promise((resolve) => {
    respondToTitle = resolve;
  });
  const server = createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : undefined;
    requests.push({ method: request.method, path: request.url, headers: request.headers, body });
    response.setHeader("content-type", "application/json");
    if (request.method === "POST" && request.url === "/v1/text/generate") {
      respondToTitle((text, status = 200) => {
        response.statusCode = status;
        response.end(JSON.stringify(status === 200
          ? { version: "kbrain.agent.v1", text, model }
          : { error: "Title provider unavailable" }));
      });
    } else if (request.method === "PATCH" && request.url === "/v1/sessions/backend-conversation") {
      session.title = body.title;
      response.end(JSON.stringify(session));
    } else {
      response.statusCode = 404;
      response.end(JSON.stringify({ error: "Unexpected endpoint" }));
    }
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const previousFetch = globalThis.fetch;
  const previousStorage = globalThis.localStorage;
  const previousWindow = globalThis.window;
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => storage.get(key) ?? null,
    setItem: (key, value) => storage.set(key, value),
  };
  globalThis.window = { setTimeout, clearTimeout };
  // Only relocate the default backend origin; fetch, client and runtime stay real.
  globalThis.fetch = (input, init) => {
    const url = new URL(String(input));
    assert.equal(url.origin, "http://127.0.0.1:47321");
    url.port = String(server.address().port);
    return previousFetch(url, init);
  };
  t.after(async () => {
    globalThis.fetch = previousFetch;
    if (previousStorage === undefined) delete globalThis.localStorage;
    else globalThis.localStorage = previousStorage;
    if (previousWindow === undefined) delete globalThis.window;
    else globalThis.window = previousWindow;
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  const root = createTsModuleLoader();
  let tauriCalls = 0;
  const loader = createTsModuleLoader({
    mocks: {
      react: { useRef: (current) => ({ current }) },
      [root.resolveLocal("src/lib/providers/runtime/providerRuntimeConfig.ts")]: {
        getProviderRuntimeBackend: () => "kbrain",
      },
      [root.resolveLocal("src/shims/tauriCore.ts")]: {
        invoke() { tauriCalls++; throw new Error("Unexpected Tauri IPC"); },
      },
    },
  });
  const runtimeConnection = loader.loadModule("src/lib/kbrain/runtimeConnection.ts");
  runtimeConnection.setKBrainRuntimeConnection({
    baseUrl: "http://127.0.0.1:47321",
    token: "",
    protocolVersion: "kbrain.agent.v1",
  });
  const { startConversationTitleJob } = loader.loadModule("src/pages/chat/runtime/conversationTitleJob.ts");
  const { useConversationHistoryActions } = loader.loadModule("src/pages/chat/history/useConversationHistoryActions.ts");
  const { createConversationStateFromContext } = loader.loadModule("src/lib/chat/conversation/conversationState.ts");
  const { setKBrainSessionId } = loader.loadModule("src/lib/kbrain/mapping.ts");
  setKBrainSessionId("conversation-1", session.id);
  const state = createConversationStateFromContext({
    messages: [{ role: "user", content: "Build a fast settings drawer", timestamp: 1 }],
  });
  let row = { id: "conversation-1", title: "New conversation", isPending: true };
  let titlePersisted;
  const persisted = new Promise((resolve) => { titlePersisted = resolve; });
  const sidebarStore = {
    peek: () => row,
    upsertLocal: (next) => {
      row = next;
      if (!next.isPending && next.title === "Backend generated title" && session.title === next.title) {
        titlePersisted();
      }
    },
  };
  const titleJobRef = { current: null };
  const previews = [];
  const controller = new AbortController();
  const titlePromise = startConversationTitleJob({
    providerId: "codex",
    model: model.model,
    runtime: {
      backend: "kbrain", backendModelProvider: model.provider,
      baseUrl: "https://forbidden-provider.test", apiKey: "provider-secret",
      customHeaders: [{ key: "Authorization", value: "Bearer header-secret" }],
      reasoning: "xhigh", promptCachingEnabled: true, nativeWebSearchEnabled: true,
    },
    signal: controller.signal,
    conversationId: row.id,
    titleSourceText: "Build a fast settings drawer",
    content: "Unused content",
    locale: "en-US",
    sidebarStore,
    titleJobRef,
    gatewayBridgeEvents: { queueTitle: (title, force) => previews.push({ title, force }) },
  });
  const { persistConversation } = useConversationHistoryActions({
    conversationState: state,
    conversationRuntimeCacheRef: { current: new Map() },
    conversationPersistenceCursorRef: { current: new Map() },
    markLocalHistorySnapshotSynced() {},
    updateConversationRuntimeEntry() {},
    sidebarStore,
    titleJobRef,
    t: () => "New conversation",
  });
  const persist = (titleLookahead = true) => persistConversation({
    conversationId: row.id, sessionId: "session-1", providerId: model.provider,
    model: model.model, state, fallbackTitle: "Build a fast settings drawer", createdAt: 1,
    titlePromise, titleLookahead,
  });
  await callback({ requests, titleRequested, titlePromise, persist, persisted, controller,
    previews, titleJobRef, getRow: () => row, sidebarStore, session });
  assert.equal(tauriCalls, 0);
  const [request] = requests;
  assert.equal(request.method, "POST");
  assert.equal(request.path, "/v1/text/generate");
  assert.equal(request.headers.authorization, undefined);
  assert.deepEqual(request.body.model, model);
  assert.equal(request.body.output, "text");
  assert.equal(request.body.messages[0].role, "system");
  assert.match(request.body.messages[0].content[0].text, /concise conversation titles/i);
  assert.match(request.body.messages[1].content[0].text, /within 10 words.*\nBuild a fast settings drawer/i);
  assert.doesNotMatch(JSON.stringify(request), /provider-secret|header-secret|forbidden-provider|Unused content/);
}

for (const late of [false, true]) {
  test(`shipped title job generates over HTTP and persists ${late ? "late" : "lookahead"} K-brain title`, { timeout: 10_000 }, async (t) => {
    await withTitleHttpFixture(t, async ({ titleRequested, titlePromise, persist, persisted, getRow, requests, previews, session }) => {
      const respond = await titleRequested;
      if (late) {
        assert.ok(await persist(false));
        assert.equal(getRow().title, "Build a fast settings drawer");
      }
      respond('"Backend generated title"');
      assert.equal(await titlePromise, "Backend generated title");
      if (!late) {
        assert.equal(getRow().title, "Backend generated title");
        assert.ok(await persist());
      } else {
        assert.equal(getRow().title, "Build a fast settings drawer");
      }
      await persisted;
      assert.equal(session.title, "Backend generated title");
      assert.equal(getRow().isPending, undefined);
      assert.equal(previews.at(-1).title, "Backend generated title");
      assert.deepEqual(requests.map(({ method, path }) => ({ method, path })), [
        { method: "POST", path: "/v1/text/generate" },
        { method: "PATCH", path: "/v1/sessions/backend-conversation" },
      ]);
      assert.deepEqual(requests[1].body, { title: "Backend generated title" });
    });
  });
}

for (const failure of ["http", "empty", "abort"]) {
  test(`shipped K-brain title job preserves fallback on ${failure}`, { timeout: 10_000 }, async (t) => {
    await withTitleHttpFixture(t, async ({ titleRequested, titlePromise, persist, controller, getRow, requests, previews }) => {
      const respond = await titleRequested;
      if (failure === "abort") controller.abort();
      else respond("", failure === "http" ? 503 : 200);
      assert.equal(await titlePromise, null);
      assert.equal(getRow().title, "New conversation");
      assert.ok(await persist());
      assert.equal(getRow().title, "Build a fast settings drawer");
      assert.equal(requests.length, 1);
      assert.deepEqual(previews, []);
    });
  });
}

test("late generated title does not overwrite a manual rename", { timeout: 10_000 }, async (t) => {
  await withTitleHttpFixture(t, async ({ titleRequested, titlePromise, persist, getRow, sidebarStore, requests }) => {
    const respond = await titleRequested;
    assert.ok(await persist(false));
    sidebarStore.upsertLocal({ ...getRow(), title: "My manual title" });
    respond("Backend generated title");
    await titlePromise;
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(getRow().title, "My manual title");
    assert.equal(requests.length, 1);
  });
});

for (const outcome of ["error", "empty"]) {
  test(`direct title jobs preserve null fallback on ${outcome}`, async () => {
    const loader = createTsModuleLoader({
      mocks: {
        "../../../lib/providers/llm": {
          assistantMessageToText: (assistant) => assistant.text,
          async streamAssistantMessage() {
            if (outcome === "error") throw new Error("Provider unavailable");
            return { text: "" };
          },
        },
      },
    });
    const { startConversationTitleJob } = loader.loadModule("src/pages/chat/runtime/conversationTitleJob.ts");
    const row = { id: "conversation-1", title: "New conversation", isPending: true };
    const titleJobRef = { current: null };
    assert.equal(await startConversationTitleJob({
      providerId: "codex", model: "gpt-5", runtime: { backend: "direct" },
      signal: new AbortController().signal, conversationId: row.id,
      titleSourceText: "Build a drawer", content: "Build a drawer", locale: "en-US",
      titleJobRef,
      sidebarStore: { peek: () => row, upsertLocal() { assert.fail("Unexpected preview"); } },
      gatewayBridgeEvents: { queueTitle() { assert.fail("Unexpected gateway title"); } },
    }), null);
    assert.equal(await titleJobRef.current.promise, null);
  });
}

test("title generation failures are logged once with the conversation id, aborts are not", async (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  for (const abort of [false, true]) {
    const controller = new AbortController();
    const loader = createTsModuleLoader({
      mocks: {
        "../../../lib/providers/llm": {
          assistantMessageToText: (assistant) => assistant.text,
          async streamAssistantMessage() {
            if (abort) {
              controller.abort();
              throw Object.assign(new Error("aborted"), { name: "AbortError" });
            }
            throw new Error("Provider unavailable");
          },
        },
      },
    });
    const { startConversationTitleJob } = loader.loadModule("src/pages/chat/runtime/conversationTitleJob.ts");
    const row = { id: "conversation-1", title: "New conversation", isPending: true };
    assert.equal(await startConversationTitleJob({
      providerId: "codex", model: "gpt-5", runtime: { backend: "direct" },
      signal: controller.signal, conversationId: row.id,
      titleSourceText: "Build a drawer", content: "Build a drawer", locale: "en-US",
      titleJobRef: { current: null },
      sidebarStore: { peek: () => row, upsertLocal() {} },
      gatewayBridgeEvents: { queueTitle() {} },
    }), null);
  }
  assert.equal(warn.mock.callCount(), 1);
  const [message, details] = warn.mock.calls[0].arguments;
  assert.match(message, /title generation failed/);
  assert.equal(details.conversationId, "conversation-1");
  assert.equal(details.reason, "Provider unavailable");
});

// ---- Generated title reaching K-brain (conversationTitleSync.ts) ----

const flushAsync = () => new Promise((resolve) => setImmediate(resolve));

function createFakeTimer() {
  let now = 0;
  let nextId = 0;
  const pending = new Map();
  const timer = {
    setTimeout(callback, delayMs) {
      nextId += 1;
      pending.set(nextId, { at: now + delayMs, callback, delayMs });
      return nextId;
    },
    clearTimeout(id) {
      pending.delete(id);
    },
    now: () => now,
  };
  return {
    timer,
    pendingDelays: () => [...pending.values()].map((entry) => entry.delayMs),
    pendingCount: () => pending.size,
    /** Fires every timer due within `ms`, in order, letting each attempt settle. */
    async advance(ms) {
      const target = now + ms;
      await flushAsync();
      for (;;) {
        const [id, entry] = [...pending.entries()].sort((a, b) => a[1].at - b[1].at)[0] ?? [];
        if (!entry || entry.at > target) break;
        pending.delete(id);
        now = entry.at;
        entry.callback();
        await flushAsync();
      }
      now = target;
      await flushAsync();
    },
  };
}

function busyError(message = "session has an active turn") {
  return Object.assign(new Error(message), { status: 409 });
}

function createTitleSyncHarness({
  title = "Generated title",
  row = { id: "conversation-1", title: "Build a fast settings drawer", updatedAt: 1 },
  rename,
  running = () => false,
  policy,
} = {}) {
  const sync = createTsModuleLoader().loadModule("src/pages/chat/runtime/conversationTitleSync.ts");
  const fake = createFakeTimer();
  const logs = [];
  const registry = sync.createConversationTitleSyncRegistry({
    timer: fake.timer,
    policy,
    log: (message, details) => logs.push({ message, details }),
  });
  const state = { row, renames: [], synced: [], upserts: [] };
  const sidebarStore = {
    peek: (id) => (state.row && state.row.id === id ? state.row : undefined),
    upsertLocal: (next) => {
      state.upserts.push(next);
      state.row = next;
    },
  };
  const renameChatHistory = async (id, nextTitle) => {
    state.renames.push(nextTitle);
    await rename?.(state.renames.length, nextTitle);
    return { id, title: nextTitle, updatedAt: 100 + state.renames.length };
  };
  const createAttempt = (titlePromise) =>
    sync.createKBrainTitleSyncAttempt({
      conversationId: "conversation-1",
      titlePromise,
      automaticTitles: ["Build a fast settings drawer", "Build a fast settings drawer", "New conversation"],
      sidebarStore,
      isConversationRunning: running,
      markLocalHistorySnapshotSynced: (id, updatedAt) => state.synced.push(updatedAt),
      renameChatHistory,
    });
  const titlePromise = Promise.resolve(title);
  const start = (promise = titlePromise) =>
    registry.schedule("conversation-1", promise, createAttempt(promise));
  return { sync, fake, logs, registry, state, start, titlePromise, createAttempt };
}

for (const outcome of ["answers", "fails"]) {
  test(`a superseded title write whose PATCH ${outcome} late does not lift the newer attempt's mark`, async () => {
    const patches = [];
    const h = createTitleSyncHarness({
      rename: () => {
        const patch = {};
        patch.promise = new Promise((resolve, reject) => Object.assign(patch, { resolve, reject }));
        patches.push(patch);
        return patch.promise;
      },
    });
    h.start(); // job A: PATCH in flight
    await h.fake.advance(0);
    assert.deepEqual(h.state.synced, [Number.MAX_SAFE_INTEGER]);

    h.start(Promise.resolve("Newer title")); // job B supersedes A and takes the mark
    await h.fake.advance(0);
    assert.deepEqual(h.state.renames, ["Generated title", "Newer title"]);
    assert.deepEqual(h.state.synced, [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER]);

    if (outcome === "answers") patches[0].resolve();
    else patches[0].reject(busyError());
    await h.fake.advance(0);
    assert.deepEqual(
      h.state.synced,
      [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER],
      "A's late answer leaves B's in-flight mark alone",
    );
    assert.equal(h.state.row.title, "Build a fast settings drawer", "A writes nothing back");

    patches[1].resolve();
    await h.fake.advance(0);
    assert.deepEqual(h.state.synced, [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER, 102]);
    assert.equal(h.state.row.title, "Newer title");
    assert.equal(h.registry.isActive("conversation-1"), false);
  });
}

test("K-brain title write retries while the session mapping does not exist yet", async () => {
  const h = createTitleSyncHarness({
    rename: (attempt) => {
      if (attempt === 1) throw new Error("K-brain session mapping not found for conversation conversation-1");
    },
  });
  h.start();
  await h.fake.advance(0);
  assert.deepEqual(h.state.renames, ["Generated title"]);
  assert.deepEqual(h.fake.pendingDelays(), [2_000]);
  // Each attempt is bracketed: in flight -> MAX, failed -> -1 so history sync is not muted while waiting.
  assert.deepEqual(h.state.synced, [Number.MAX_SAFE_INTEGER, -1]);
  await h.fake.advance(2_000);
  assert.deepEqual(h.state.renames, ["Generated title", "Generated title"]);
  assert.deepEqual(h.state.synced, [Number.MAX_SAFE_INTEGER, -1, Number.MAX_SAFE_INTEGER, 102]);
  assert.equal(h.state.row.title, "Generated title");
  assert.equal(h.state.row.isPending, undefined);
  assert.equal(h.registry.isActive("conversation-1"), false);
  assert.equal(h.fake.pendingCount(), 0);
  assert.deepEqual(h.logs, []);
});

test("K-brain title write backs off on 409 busy and succeeds once the session is idle", async () => {
  const h = createTitleSyncHarness({
    rename: (attempt) => {
      if (attempt === 1) throw busyError();
      if (attempt === 2) throw busyError("session has queued work");
      if (attempt === 3) throw busyError();
    },
  });
  h.start();
  await h.fake.advance(0);
  assert.deepEqual(h.fake.pendingDelays(), [2_000]);
  await h.fake.advance(2_000);
  assert.deepEqual(h.fake.pendingDelays(), [4_000]);
  await h.fake.advance(4_000);
  assert.deepEqual(h.fake.pendingDelays(), [8_000]);
  await h.fake.advance(8_000);
  assert.equal(h.state.renames.length, 4);
  assert.equal(h.state.row.title, "Generated title");
  assert.equal(h.fake.pendingCount(), 0);
  assert.deepEqual(h.logs, []);
});

test("K-brain title retry delays grow, honour Retry-After and stay capped", () => {
  const { conversationTitleSyncDelay, DEFAULT_CONVERSATION_TITLE_SYNC_POLICY: policy } =
    createTsModuleLoader().loadModule("src/pages/chat/runtime/conversationTitleSync.ts");
  const delays = Array.from({ length: policy.maxAttempts - 1 }, (_, index) =>
    conversationTitleSyncDelay(policy, index + 1),
  );
  assert.deepEqual(delays.slice(0, 7), [2_000, 4_000, 8_000, 16_000, 32_000, 60_000, 60_000]);
  const total = delays.reduce((sum, delay) => sum + delay, 0);
  // Several minutes of coverage, within the hard total cap.
  assert.ok(total >= 5 * 60_000, `total ${total}`);
  assert.ok(total <= policy.maxTotalMs, `total ${total}`);
  assert.equal(conversationTitleSyncDelay(policy, 1, 10_000), 10_000);
  assert.equal(conversationTitleSyncDelay(policy, 1, 10 * 60_000), 60_000);
});

test("K-brain title write gives up after the attempt cap and logs once", async () => {
  const h = createTitleSyncHarness({
    policy: { initialDelayMs: 1_000, maxDelayMs: 5_000, maxAttempts: 3, maxTotalMs: 60_000 },
    rename: () => {
      throw busyError();
    },
  });
  h.start();
  await h.fake.advance(60_000);
  assert.equal(h.state.renames.length, 3);
  assert.equal(h.fake.pendingCount(), 0);
  assert.equal(h.registry.isActive("conversation-1"), false);
  assert.equal(h.logs.length, 1);
  assert.match(h.logs[0].message, /gave up/);
  assert.equal(h.logs[0].details.conversationId, "conversation-1");
  assert.equal(h.logs[0].details.attempts, 3);
  assert.match(h.logs[0].details.reason, /409.*active turn/);
  assert.equal(h.state.synced.at(-1), -1);
});

test("a manual rename during the retry wait cancels the K-brain title write", async () => {
  const h = createTitleSyncHarness({
    rename: () => {
      throw busyError();
    },
  });
  h.start();
  await h.fake.advance(0);
  assert.equal(h.state.renames.length, 1);
  h.state.row = { ...h.state.row, title: "My manual title" };
  await h.fake.advance(120_000);
  assert.equal(h.state.renames.length, 1);
  assert.equal(h.state.row.title, "My manual title");
  assert.equal(h.fake.pendingCount(), 0);
  assert.equal(h.registry.isActive("conversation-1"), false);
  assert.deepEqual(h.logs, []);
});

test("K-brain's own first-message title and placeholders still count as automatic", async () => {
  const message =
    "Please build a fast settings drawer with keyboard shortcuts, search and a reset button for every section";
  const helpers = createTsModuleLoader().loadModule("src/lib/chat/page/chatPageHelpers.ts");
  const fallbackTitle = helpers.buildFallbackConversationTitle(message);
  assert.match(fallbackTitle, /\.\.\.$/);
  // What a history sync shows after K-brain derived its own title (64 chars + "…").
  const kbrainTitle = `${message.slice(0, 64)}…`;
  for (const shown of [kbrainTitle, "K-brain session", "Generated title", fallbackTitle]) {
    const sync = createTsModuleLoader().loadModule("src/pages/chat/runtime/conversationTitleSync.ts");
    let row = { id: "conversation-1", title: shown, updatedAt: 1 };
    const renames = [];
    const attempt = sync.createKBrainTitleSyncAttempt({
      conversationId: "conversation-1",
      titlePromise: Promise.resolve("Generated title"),
      automaticTitles: [fallbackTitle, fallbackTitle, "New conversation"],
      sidebarStore: { peek: () => row, upsertLocal: (next) => { row = next; } },
      markLocalHistorySnapshotSynced() {},
      renameChatHistory: async (id, title) => {
        renames.push(title);
        return { id, title, updatedAt: 2 };
      },
    });
    assert.deepEqual(await attempt({ attempt: 1, forced: false, isCancelled: () => false }), { kind: "done" }, shown);
    assert.deepEqual(renames, ["Generated title"], shown);
    assert.equal(row.title, "Generated title");
  }
});

test("a pending row shows the title locally and K-brain gets it once the row is real", async () => {
  const h = createTitleSyncHarness({
    row: { id: "conversation-1", title: "New conversation", updatedAt: 1, isPending: true },
  });
  h.start();
  await h.fake.advance(0);
  assert.deepEqual(h.state.renames, []);
  assert.equal(h.state.row.title, "Generated title");
  assert.equal(h.state.row.isPending, true);
  assert.deepEqual(h.state.synced, []);
  await h.fake.advance(2_000);
  assert.deepEqual(h.state.renames, []);
  // A history sync now lists the conversation with K-brain's fallback title.
  h.state.row = { id: "conversation-1", title: "Build a fast settings drawer", updatedAt: 5 };
  await h.fake.advance(4_000);
  assert.deepEqual(h.state.renames, ["Generated title"]);
  assert.equal(h.state.row.title, "Generated title");
  assert.equal(h.state.row.isPending, undefined);
  assert.equal(h.fake.pendingCount(), 0);
});

test("a newer title job supersedes the waiting loop of the older one", async () => {
  const h = createTitleSyncHarness({
    rename: (_attempt, title) => {
      if (title === "Old title") throw busyError();
    },
  });
  const oldJob = Promise.resolve("Old title");
  h.start(oldJob);
  await h.fake.advance(0);
  assert.deepEqual(h.state.renames, ["Old title"]);
  assert.equal(h.fake.pendingCount(), 1);
  const newJob = Promise.resolve("New title");
  h.start(newJob);
  await h.fake.advance(0);
  assert.deepEqual(h.state.renames, ["Old title", "New title"]);
  await h.fake.advance(120_000);
  assert.deepEqual(h.state.renames, ["Old title", "New title"]);
  assert.equal(h.state.row.title, "New title");
  assert.equal(h.fake.pendingCount(), 0);
  // A late persist of the old job does not overwrite the newer title.
  h.start(oldJob);
  await h.fake.advance(0);
  assert.deepEqual(h.state.renames, ["Old title", "New title"]);
});

test("the same title job wakes its waiting loop and is not written twice after success", async () => {
  let runningTurn = true;
  const h = createTitleSyncHarness({ running: () => runningTurn });
  h.start();
  await h.fake.advance(0);
  // A running local turn always gets 409, so the timer attempt does not even ask.
  assert.deepEqual(h.state.renames, []);
  assert.deepEqual(h.fake.pendingDelays(), [2_000]);
  // Turn-end persist of the same job: immediate attempt even before the flag clears.
  h.start();
  await h.fake.advance(0);
  assert.deepEqual(h.state.renames, ["Generated title"]);
  assert.equal(h.fake.pendingCount(), 0);
  runningTurn = false;
  h.start();
  await h.fake.advance(60_000);
  assert.deepEqual(h.state.renames, ["Generated title"]);
});

test("a non-retryable K-brain title failure is logged once and not retried", async () => {
  const h = createTitleSyncHarness({
    rename: () => {
      throw Object.assign(new Error("internal error"), { status: 500 });
    },
  });
  h.start();
  await h.fake.advance(120_000);
  assert.equal(h.state.renames.length, 1);
  assert.equal(h.fake.pendingCount(), 0);
  assert.equal(h.logs.length, 1);
  assert.match(h.logs[0].message, /title sync failed/);
  assert.equal(h.logs[0].details.conversationId, "conversation-1");
  assert.equal(h.logs[0].details.reason, "HTTP 500: internal error");
  assert.deepEqual(h.state.synced, [Number.MAX_SAFE_INTEGER, -1]);
});

test("cancel stops a waiting K-brain title loop without leaking its timer", async () => {
  const h = createTitleSyncHarness({
    rename: () => {
      throw busyError();
    },
  });
  h.start();
  await h.fake.advance(0);
  assert.equal(h.fake.pendingCount(), 1);
  h.registry.cancel("conversation-1");
  assert.equal(h.fake.pendingCount(), 0);
  await h.fake.advance(120_000);
  assert.equal(h.state.renames.length, 1);
  assert.deepEqual(h.logs, []);
});

test("K-brain title errors are classified as retryable only when the session can accept it later", () => {
  const { classifyConversationTitleSyncError: classify } =
    createTsModuleLoader().loadModule("src/pages/chat/runtime/conversationTitleSync.ts");
  assert.equal(classify(busyError()).retryable, true);
  assert.equal(classify(busyError("session has queued work")).retryable, true);
  assert.equal(classify(new Error("K-brain session mapping not found for conversation c")).retryable, true);
  assert.equal(classify(Object.assign(new Error("down"), { code: "KBRAIN_TRANSPORT_UNAVAILABLE" })).retryable, true);
  assert.equal(classify(new Error("K-brain backend connection is not ready")).retryable, true);
  assert.deepEqual(classify(Object.assign(busyError(), { retryAfterMs: 3_000 })).retryAfterMs, 3_000);
  assert.equal(classify(Object.assign(new Error("gone"), { status: 404 })).retryable, false);
  assert.equal(
    classify(new Error("K-brain conversation was removed while its mutation was being confirmed")).retryable,
    false,
  );
});

function loadPersistHarness({
  backend,
  rename,
  running = () => false,
  message = "Build a fast settings drawer",
  fallbackTitle = "Build a fast settings drawer",
}) {
  const root = createTsModuleLoader();
  const renames = [];
  const synced = [];
  const loader = createTsModuleLoader({
    mocks: {
      react: { useRef: (current) => ({ current }) },
      [root.resolveLocal("src/lib/providers/runtime/providerRuntimeConfig.ts")]: {
        getProviderRuntimeBackend: () => backend,
      },
      [root.resolveLocal("src/lib/chat/history/chatHistory.ts")]: {
        buildChatHistoryRevision: () => "stamped",
        persistConversationRuntime: async (params) => ({
          id: params.conversationId,
          title: params.title,
          updatedAt: params.updatedAt,
          createdAt: params.createdAt,
        }),
        renameChatHistory: async (id, title) => {
          renames.push(title);
          await rename(renames.length, title);
          return { id, title, updatedAt: 1_000 + renames.length };
        },
      },
    },
  });
  const { useConversationHistoryActions } = loader.loadModule("src/pages/chat/history/useConversationHistoryActions.ts");
  const { createConversationStateFromContext } = loader.loadModule("src/lib/chat/conversation/conversationState.ts");
  const state = createConversationStateFromContext({
    messages: [{ role: "user", content: message, timestamp: 1 }],
  });
  let row = { id: "conversation-1", title: "New conversation", isPending: true, updatedAt: 1 };
  const titleJobRef = { current: null };
  const actions = useConversationHistoryActions({
    conversationState: state,
    conversationRuntimeCacheRef: { current: new Map() },
    conversationPersistenceCursorRef: { current: new Map() },
    markLocalHistorySnapshotSynced: (_id, updatedAt) => synced.push(updatedAt),
    isConversationRunning: running,
    updateConversationRuntimeEntry() {},
    sidebarStore: { peek: () => row, upsertLocal: (next) => { row = next; } },
    titleJobRef,
    t: () => "New conversation",
  });
  const persist = (titlePromise) => actions.persistConversation({
    conversationId: "conversation-1", sessionId: "session-1", providerId: "provider-1",
    model: "gpt-5", state, fallbackTitle, createdAt: 1,
    titlePromise, titleLookahead: false,
  });
  return {
    persist,
    renames,
    synced,
    titleJobRef,
    getRow: () => row,
    setRow: (next) => {
      row = next;
    },
  };
}

test("non-K-brain backend still renames once and never retries", async () => {
  const h = loadPersistHarness({
    backend: "local",
    rename: () => {
      throw busyError();
    },
  });
  const titlePromise = Promise.resolve("Generated title");
  h.titleJobRef.current = { conversationId: "conversation-1", promise: titlePromise };
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  await new Promise((resolve) => setTimeout(resolve, 50));
  assert.deepEqual(h.renames, ["Generated title"]);
  assert.equal(h.synced.at(-1), -1);
  assert.equal(h.getRow().title, "Build a fast settings drawer");
  assert.equal(h.titleJobRef.current, null);
});

test("K-brain persist wakes the title loop on the turn-end persist of the same job", async () => {
  let runningTurn = true;
  const h = loadPersistHarness({
    backend: "kbrain",
    running: () => runningTurn,
    rename: () => {},
  });
  const titlePromise = Promise.resolve("Generated title");
  h.titleJobRef.current = { conversationId: "conversation-1", promise: titlePromise };
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  // The title settled, so the job slot is free even though K-brain has no title yet.
  assert.equal(h.titleJobRef.current, null);
  assert.deepEqual(h.renames, []);
  assert.equal(h.getRow().title, "Build a fast settings drawer");
  // Terminal persist of the same job (the local run flag is still set at that point).
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  assert.deepEqual(h.renames, ["Generated title"]);
  assert.equal(h.getRow().title, "Generated title");
  runningTurn = false;
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  assert.deepEqual(h.renames, ["Generated title"]);
});

// ---- Reference-led first messages (raw tokens in K-brain's own title) ----

function referenceLedFixture() {
  const root = createTsModuleLoader();
  const { formatConversationMentionToken } = root.loadModule(
    "@liveagent/ui/lib/chat/mentionReferences.ts",
  );
  const { buildUserMessageDisplayText } = root.loadModule(
    "@liveagent/ui/lib/chat/userMessageText.ts",
  );
  const { buildFallbackConversationTitle } = root.loadModule("src/lib/chat/page/chatPageHelpers.ts");
  const { buildKBrainSessionFallbackTitle } = root.loadModule("src/lib/kbrain/sessionTitle.ts");
  const message = `${formatConversationMentionToken({
    id: "0b9a44ee-074d-469c-8ffe-a8ec317361b2",
    title: "WebUI 会话列表同步排查",
  })} 把它最早讨论的内容也读出来`;
  return {
    message,
    // What useSendChatTurn stores as the fallback title for this message.
    fallbackTitle: buildFallbackConversationTitle(buildUserMessageDisplayText(message)),
    // What a history sync shows once K-brain titled the session itself.
    kbrainTitle: buildKBrainSessionFallbackTitle(message),
  };
}

test("generated title replaces K-brain's raw reference-token title after a sync", async () => {
  const fixture = referenceLedFixture();
  assert.equal(fixture.fallbackTitle, "WebUI 会话列表同步排查 把它最早讨论的内容也读出来");
  assert.ok(fixture.kbrainTitle.startsWith("[conversation: WebUI"), fixture.kbrainTitle);
  let runningTurn = true;
  const h = loadPersistHarness({
    backend: "kbrain",
    running: () => runningTurn,
    rename: () => {},
    message: fixture.message,
    fallbackTitle: fixture.fallbackTitle,
  });
  const titlePromise = Promise.resolve("读取 WebUI 会话最早内容");
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  assert.deepEqual(h.renames, []);
  assert.equal(h.getRow().title, fixture.fallbackTitle);
  // A history sync replaces the row with K-brain's first-message title.
  h.setRow({ id: "conversation-1", title: fixture.kbrainTitle, updatedAt: 5 });
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  assert.deepEqual(h.renames, ["读取 WebUI 会话最早内容"]);
  assert.equal(h.getRow().title, "读取 WebUI 会话最早内容");
  runningTurn = false;
});

test("failed generation writes the readable fallback once the session is idle", async () => {
  const fixture = referenceLedFixture();
  let runningTurn = true;
  const h = loadPersistHarness({
    backend: "kbrain",
    running: () => runningTurn,
    rename: () => {},
    message: fixture.message,
    fallbackTitle: fixture.fallbackTitle,
  });
  // The title job resolves null on a model error, abort or offline backend.
  const titlePromise = Promise.resolve(null);
  h.titleJobRef.current = { conversationId: "conversation-1", promise: titlePromise };
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  assert.equal(h.titleJobRef.current, null);
  // The turn is still running: nothing is written yet.
  assert.deepEqual(h.renames, []);
  h.setRow({ id: "conversation-1", title: fixture.kbrainTitle, updatedAt: 5 });
  // Turn-end persist of the same job.
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  assert.deepEqual(h.renames, [fixture.fallbackTitle]);
  assert.equal(h.getRow().title, fixture.fallbackTitle);
  assert.doesNotMatch(h.getRow().title, /\[conversation:|\]\(/);
  runningTurn = false;
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  assert.deepEqual(h.renames, [fixture.fallbackTitle]);
});

test("failed generation on a plain-text message keeps K-brain's own title", async () => {
  const h = loadPersistHarness({ backend: "kbrain", rename: () => {} });
  const titlePromise = Promise.resolve(null);
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  h.setRow({ id: "conversation-1", title: "Build a fast settings drawer", updatedAt: 5 });
  assert.ok(await h.persist(titlePromise));
  await flushAsync();
  // The readable fallback is the same text K-brain titled the session with.
  assert.deepEqual(h.renames, []);
});

test("readable fallback is never written over a manual rename", async () => {
  const fixture = referenceLedFixture();
  const sync = createTsModuleLoader().loadModule("src/pages/chat/runtime/conversationTitleSync.ts");
  let row = { id: "conversation-1", title: fixture.kbrainTitle, updatedAt: 1 };
  const renames = [];
  const attemptFor = () =>
    sync.createKBrainTitleSyncAttempt({
      conversationId: "conversation-1",
      titlePromise: Promise.resolve(null),
      automaticTitles: [
        fixture.fallbackTitle,
        fixture.fallbackTitle,
        "New conversation",
        fixture.kbrainTitle,
      ],
      readableFallbackTitle: fixture.fallbackTitle,
      sidebarStore: { peek: () => row, upsertLocal: (next) => { row = next; } },
      markLocalHistorySnapshotSynced() {},
      renameChatHistory: async (id, title) => {
        renames.push(title);
        return { id, title, updatedAt: 2 };
      },
    });
  row = { ...row, title: "[conversation: WebUI" };
  assert.deepEqual(await attemptFor()({ attempt: 1, forced: true, isCancelled: () => false }), { kind: "stop" });
  row = { ...row, title: "My manual title" };
  assert.deepEqual(await attemptFor()({ attempt: 1, forced: true, isCancelled: () => false }), { kind: "stop" });
  assert.deepEqual(renames, []);
  // Without a readable fallback a failed generation still writes nothing.
  row = { ...row, title: fixture.kbrainTitle };
  const noFallback = sync.createKBrainTitleSyncAttempt({
    conversationId: "conversation-1",
    titlePromise: Promise.resolve(null),
    automaticTitles: [fixture.kbrainTitle],
    sidebarStore: { peek: () => row, upsertLocal: (next) => { row = next; } },
    markLocalHistorySnapshotSynced() {},
    renameChatHistory: async () => {
      throw new Error("must not rename");
    },
  });
  assert.deepEqual(await noFallback({ attempt: 1, forced: true, isCancelled: () => false }), { kind: "stop" });
});
