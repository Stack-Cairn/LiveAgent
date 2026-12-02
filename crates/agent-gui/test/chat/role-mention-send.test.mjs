// Run options agent_roles / referenced_roles (K-brain capability agent_roles): agent turns declare
// that the cards show roles and carry the roles named with @ (checked against the role table,
// IDs only); plan mode and chat turns name none; the client drops both fields for a backend
// without the capability, which would refuse them with 400.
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
const { draftMentionReferences } = loader.loadModule("src/pages/chat/runtime/draftMentions.ts");
const store = loader.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");

const roles = [
  { id: "idea", name: "Ideas", description: "", prompt: "", enabled: true },
  { id: "backend", name: "Backend", description: "", prompt: "", enabled: true },
  { id: "off", name: "Off", description: "", prompt: "", enabled: false },
];

test.beforeEach(() => {
  store.publishComposerRoles({ supported: true, roles, canChoose: () => false, mentionable: true });
});

const picked = [
  { id: "idea", name: "Ideas" },
  { id: "off", name: "Off" },
  { id: "deleted", name: "Deleted" },
  { id: "backend", name: "Backend" },
];

test("agent turns declare agent_roles and carry the enabled named roles as IDs", () => {
  const options = canonicalRunOptions({
    effectiveWorkdir: "/w",
    runtime: {},
    conversationId: "c",
    referencedRoles: picked,
  });
  assert.equal(options.agent_roles, true);
  assert.deepEqual(options.referenced_roles, [{ id: "idea" }, { id: "backend" }]);
  const none = canonicalRunOptions({ effectiveWorkdir: "/w", runtime: {}, conversationId: "c" });
  assert.equal(none.agent_roles, true);
  assert.equal("referenced_roles" in none, false);
});

test("plan mode and chat turns name no role", () => {
  const plan = canonicalRunOptions({
    effectiveWorkdir: "/w",
    runtime: {},
    conversationId: "c",
    planModeEnabled: true,
    referencedRoles: picked,
  });
  assert.equal("referenced_roles" in plan, false);
  const chat = canonicalRunOptions({ conversationCwd: "/w", runtime: {}, referencedRoles: picked });
  assert.equal("agent_roles" in chat, false);
  assert.equal("referenced_roles" in chat, false);
});

test("without the capability in the settings no role is carried", () => {
  store.publishComposerRoles({ supported: true, roles, canChoose: () => false, mentionable: false });
  const options = canonicalRunOptions({
    effectiveWorkdir: "/w",
    runtime: {},
    conversationId: "c",
    referencedRoles: picked,
  });
  assert.equal("referenced_roles" in options, false);
});

test("the send takes role mentions from the draft, normalized", () => {
  const draft = {
    conversationMentions: [],
    roleMentions: [...picked, { id: "idea", name: "dup" }, { id: "bad id", name: "x" }],
  };
  assert.deepEqual(
    draftMentionReferences(draft, "c").referencedRoles.map((role) => role.id),
    ["idea", "off", "deleted", "backend"],
  );
  assert.deepEqual(draftMentionReferences(null, "c").referencedRoles, []);
});

test("agent_roles and referenced_roles reach K-brain only when it advertises agent_roles", async () => {
  const base = { model_child_sessions: 1 };
  for (const capabilities of [{ ...base, agent_roles: 1 }, base, null]) {
    let options;
    const client = createKBrainClient({
      baseUrl: "http://role-options.test",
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
      prompt: "ask [role: Ideas](role:idea)",
      options: {
        mode: "agent",
        child_sessions: true,
        agent_roles: true,
        referenced_roles: [{ id: "idea" }],
      },
    });
    const label = `capabilities=${JSON.stringify(capabilities)}`;
    if (capabilities?.agent_roles === 1) {
      assert.equal(options.agent_roles, true, label);
      assert.deepEqual(options.referenced_roles, [{ id: "idea" }], label);
    } else {
      assert.equal("agent_roles" in options, false, label);
      assert.equal("referenced_roles" in options, false, label);
    }
  }
});
