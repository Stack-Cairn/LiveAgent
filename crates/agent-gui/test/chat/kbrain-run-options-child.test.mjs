// Run options child_sessions / child_session_limit (K-brain capability model_child_sessions):
// agent turns ask for the StartSession tool with the limit from settings; the client drops
// both fields for backends without the capability, so older K-brain behaves as before.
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
const { canonicalRunOptions } = loader.loadModule(
  "src/pages/chat/turns/runKBrainConversationTurn.ts",
);
const { createKBrainClient } = loader.loadModule("src/lib/kbrain/client.ts");
const { normalizeChildSessionLimit } = loader.loadModule(
  "@liveagent/ui/lib/settings/normalizers.ts",
);

test("agent turns ask for child sessions with the configured limit", () => {
  const options = canonicalRunOptions({ effectiveWorkdir: "/w", runtime: {}, childSessionLimit: 2 });
  assert.equal(options.child_sessions, true);
  assert.equal(options.child_session_limit, 2);
  // Missing or out-of-range settings fall back to the default 5 and the 1..20 range.
  const fallback = canonicalRunOptions({ effectiveWorkdir: "/w", runtime: {} });
  assert.equal(fallback.child_session_limit, 5);
  const clamped = canonicalRunOptions({ effectiveWorkdir: "/w", runtime: {}, childSessionLimit: 99 });
  assert.equal(clamped.child_session_limit, 20);
});

test("chat turns carry no child session options", () => {
  const chat = canonicalRunOptions({ conversationCwd: "/w", runtime: {}, childSessionLimit: 3 });
  assert.equal("child_sessions" in chat, false);
  assert.equal("child_session_limit" in chat, false);
});

test("the limit normalizer keeps 1..20 and defaults to 5", () => {
  assert.equal(normalizeChildSessionLimit(undefined), 5);
  assert.equal(normalizeChildSessionLimit(0), 5);
  assert.equal(normalizeChildSessionLimit(-3), 5);
  assert.equal(normalizeChildSessionLimit("7"), 7);
  assert.equal(normalizeChildSessionLimit(3.9), 3);
  assert.equal(normalizeChildSessionLimit(21), 20);
  assert.equal(normalizeChildSessionLimit("many"), 5);
});

test("child session options reach K-brain only when it advertises model_child_sessions", async () => {
  for (const capabilities of [{ model_child_sessions: 1 }, { child_sessions: 1 }, {}, null]) {
    let options;
    const client = createKBrainClient({
      baseUrl: "http://child-options.test",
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
      prompt: "split the work",
      options: { mode: "agent", child_sessions: true, child_session_limit: 4 },
    });
    const label = `capabilities=${JSON.stringify(capabilities)}`;
    if (capabilities?.model_child_sessions === 1) {
      assert.equal(options.child_sessions, true, label);
      assert.equal(options.child_session_limit, 4, label);
    } else {
      assert.equal("child_sessions" in options, false, label);
      assert.equal("child_session_limit" in options, false, label);
      assert.equal(options.mode, "agent", label);
    }
  }
});
