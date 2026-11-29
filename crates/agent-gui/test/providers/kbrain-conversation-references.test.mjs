// Conversation references reach K-brain as run option referenced_conversations
// (capability conversation_references): mapped to K-brain sessions, capped, without the
// current conversation, sent only to backends that advertise the capability, and the
// composer offers conversation references only on such backends.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { mock } from "node:test";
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

const loader = createTsModuleLoader();
const mapping = loader.loadModule("src/lib/kbrain/mapping.ts");
const { canonicalRunOptions } = loader.loadModule(
  "src/pages/chat/turns/runKBrainConversationTurn.ts",
);
const { kbrainReferencedConversations } = loader.loadModule(
  "src/lib/kbrain/conversationReferences.ts",
);

function agentParams(referencedConversations, conversationId = "current") {
  return { effectiveWorkdir: "/w", runtime: {}, conversationId, referencedConversations };
}

test("agent turns send referenced conversations with their K-brain session ids", () => {
  storage.clear();
  mapping.setKBrainSessionId("older", "session-older");
  mapping.setKBrainSessionId("other", "session-other");
  const options = canonicalRunOptions(
    agentParams([
      { id: "older", title: "  Fix   login  ", cwd: "/w", updatedAt: 1 },
      { id: "other", title: "Other" },
    ]),
  );
  assert.deepEqual(options.referenced_conversations, [
    { id: "older", session_id: "session-older", title: "Fix login" },
    { id: "other", session_id: "session-other", title: "Other" },
  ]);
});

test("references without a K-brain session are skipped", () => {
  storage.clear();
  mapping.setKBrainSessionId("mapped", "session-mapped");
  const options = canonicalRunOptions(
    agentParams([
      { id: "unmapped", title: "Never synced" },
      { id: "mapped", title: "Mapped" },
    ]),
  );
  assert.deepEqual(options.referenced_conversations, [
    { id: "mapped", session_id: "session-mapped", title: "Mapped" },
  ]);
  const none = canonicalRunOptions(agentParams([{ id: "unmapped", title: "Never synced" }]));
  assert.equal("referenced_conversations" in none, false);
});

test("the current conversation is excluded and at most 3 references are sent", () => {
  storage.clear();
  for (const id of ["current", "a", "b", "c", "d"]) mapping.setKBrainSessionId(id, `session-${id}`);
  const options = canonicalRunOptions(
    agentParams(["current", "a", "a", "b", "c", "d"].map((id) => ({ id, title: id }))),
  );
  assert.deepEqual(
    options.referenced_conversations.map((reference) => reference.id),
    ["a", "b", "c"],
  );
});

test("turns without references and text turns carry no option", () => {
  storage.clear();
  mapping.setKBrainSessionId("older", "session-older");
  assert.equal("referenced_conversations" in canonicalRunOptions(agentParams(undefined)), false);
  assert.equal("referenced_conversations" in canonicalRunOptions(agentParams([])), false);
  const text = canonicalRunOptions({
    conversationCwd: "/w",
    runtime: {},
    conversationId: "current",
    referencedConversations: [{ id: "older", title: "Older" }],
  });
  assert.equal("referenced_conversations" in text, false);
});

test("the builder reads session ids through the given lookup", () => {
  const seen = [];
  const result = kbrainReferencedConversations(
    [
      { id: "x", title: "X" },
      { id: "y", title: "Y" },
    ],
    "current",
    (id) => {
      seen.push(id);
      return id === "x" ? " session-x " : undefined;
    },
  );
  assert.deepEqual(seen, ["x", "y"]);
  assert.deepEqual(result, [{ id: "x", session_id: "session-x", title: "X" }]);
});

test("referenced_conversations reaches K-brain only when the backend advertises it", async () => {
  const { createKBrainClient } = loader.loadModule("src/lib/kbrain/client.ts");
  const references = [{ id: "older", session_id: "session-older", title: "Older" }];
  for (const capabilities of [{ conversation_references: 1 }, {}, null]) {
    let options;
    const client = createKBrainClient({
      baseUrl: "http://fixture.test",
      fetch: async (url, init = {}) => {
        const path = new URL(url).pathname;
        if (path === "/v1/health") {
          if (!capabilities) return new Response("down", { status: 503 });
          return Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities });
        }
        if (path.endsWith("/runs")) {
          options = JSON.parse(init.body).options;
          return Response.json(
            { version: "kbrain.agent.v1", conversation_id: "s", run_id: "r", accepted_seq: 1 },
            { status: 202 },
          );
        }
        throw new Error(`unexpected ${path}`);
      },
    });
    await client.startRun({
      conversation_id: "s",
      prompt: "compare",
      options: { mode: "agent", referenced_conversations: references },
    });
    const label = `capabilities=${JSON.stringify(capabilities)}`;
    if (capabilities?.conversation_references === 1) {
      assert.deepEqual(options.referenced_conversations, references, label);
    } else {
      assert.equal("referenced_conversations" in options, false, label);
      assert.equal(options.mode, "agent", label);
    }
  }
});

test("the composer capability read follows the connected backend", async () => {
  let listener = () => {};
  let health = { conversation_references: 1 };
  const capabilityLoader = createTsModuleLoader({
    mocks: {
      "./runtimeConnection": {
        subscribeKBrainRuntimeConnection: (next) => {
          listener = next;
          return () => {};
        },
        getKBrainRuntimeConnection: () => null,
      },
      "./transport": {
        fetchKBrain: async (path) => {
          assert.equal(path, "/v1/health");
          if (!health) throw new Error("offline");
          return Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities: health });
        },
      },
    },
  });
  const { readKBrainConversationReferencesSupported } = capabilityLoader.loadModule(
    "src/lib/kbrain/conversationReferences.ts",
  );
  assert.equal(await readKBrainConversationReferencesSupported(), true);
  health = {};
  // Cached until the backend connection changes.
  assert.equal(await readKBrainConversationReferencesSupported(), true);
  listener();
  assert.equal(await readKBrainConversationReferencesSupported(), false);
  // A failed read is not an answer: it rejects instead of claiming an older backend.
  health = null;
  listener();
  await assert.rejects(readKBrainConversationReferencesSupported(), /offline/);
  // The failure is not cached; the next read asks again.
  health = { conversation_references: 1 };
  assert.equal(await readKBrainConversationReferencesSupported(), true);
});

// ---- Host wiring (composer behaviour: test/chat/composer-conversation-capability.test.mjs) ----

test("hosts wire the capability: the desktop reads it, the WebUI keeps the default", () => {
  // No behavioural route renders ChatPage or GatewayAppView in isolation; these
  // checks only assert the wiring exists and are written to survive reformatting.
  const read = (path) => readFileSync(new URL(path, import.meta.url), "utf8");
  const chatPage = read("../../src/pages/ChatPage.tsx");
  assert.match(chatPage, /useKBrainConversationReferencesSupported\(\s*\)/);
  // Focused and background pane composers both pass it.
  assert.ok((chatPage.match(/\bconversationReferencesSupported\s*[,}]/g) ?? []).length >= 2);
  for (const path of [
    "../../../agent-gateway/web/src/app/GatewayAppView.tsx",
    "../../../agent-gateway/web/src/app/workbench/GatewayConversationPaneHost.tsx",
  ]) {
    assert.doesNotMatch(read(path), /conversationReferencesSupported/, path);
  }
});

// ---- Composer hook: retries after failed health reads ----

async function mountCapabilityProbe(fetchKBrain) {
  const env = await createDomTestEnv({ mocks: { "./transport": { fetchKBrain } } });
  const runtimeConnection = env.loadModule("src/lib/kbrain/runtimeConnection.ts");
  const { useKBrainConversationReferencesSupported } = env.loadModule(
    "src/lib/kbrain/conversationReferences.ts",
  );
  function Probe() {
    return env.React.createElement("output", null, String(useKBrainConversationReferencesSupported()));
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = env.createRoot(host);
  const settle = () =>
    env.act(async () => {
      for (let index = 0; index < 20; index += 1) await Promise.resolve();
    });
  const tick = async (ms) => {
    await env.act(async () => mock.timers.tick(ms));
    await settle();
  };
  await env.act(async () => root.render(env.React.createElement(Probe)));
  await settle();
  return { env, host, root, runtimeConnection, tick };
}

const capabilityHealth = (capabilities) =>
  Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities });

test("the composer hook retries failed health reads with backoff and stops on success", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  const probe = await mountCapabilityProbe(async () => {
    reads += 1;
    if (reads <= 2) throw new Error("fetch failed");
    return capabilityHealth({ conversation_references: 1 });
  });
  try {
    assert.equal(reads, 1);
    assert.equal(probe.host.textContent, "false");
    await probe.tick(1_999);
    assert.equal(reads, 1, "no retry before the first delay");
    await probe.tick(1);
    assert.equal(reads, 2, "first retry after 2 s");
    await probe.tick(4_999);
    assert.equal(reads, 2);
    await probe.tick(1);
    assert.equal(reads, 3, "second retry after 5 s more");
    assert.equal(probe.host.textContent, "true");
    await probe.tick(120_000);
    assert.equal(reads, 3, "no further reads after a successful answer");
    await probe.env.act(async () => probe.root.unmount());
  } finally {
    mock.timers.reset();
    probe.env.cleanup();
  }
});

test("the composer hook does not retry an answer without the capability and leaks no timer", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  let reads = 0;
  let fail = false;
  const probe = await mountCapabilityProbe(async () => {
    reads += 1;
    if (fail) throw new Error("fetch failed");
    return capabilityHealth({});
  });
  try {
    assert.equal(probe.host.textContent, "false");
    await probe.tick(120_000);
    assert.equal(reads, 1, "an older backend's answer is final for this connection");

    // A new connection whose read fails schedules retries; unmounting cancels them.
    fail = true;
    await probe.env.act(async () =>
      probe.runtimeConnection.setKBrainRuntimeConnection({
        baseUrl: "http://127.0.0.1:50002",
        token: "t",
        protocolVersion: "kbrain.agent.v1",
      }),
    );
    await probe.tick(0);
    assert.equal(reads, 2);
    await probe.tick(2_000);
    assert.equal(reads, 3, "a failed read after the connection change retries");
    await probe.env.act(async () => probe.root.unmount());
    await probe.tick(300_000);
    assert.equal(reads, 3, "no read after unmount");
  } finally {
    mock.timers.reset();
    probe.env.cleanup();
  }
});
