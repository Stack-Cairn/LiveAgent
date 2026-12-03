// StartSession is in the tool settings catalog (a
// configurable, non read-only row with ask/allow/deny), and K-brain accepts a run-level
// options.tools.policies.StartSession with model_child_sessions (docs/liveagent-backend.md
// "模型开子会话": "options.tools 可以为 StartSession 设策略（不提供工具时也不报 unavailable）").
// The policy the user picks must reach K-brain on a backend with that capability; older
// backends must still not receive it.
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
const { BUILTIN_TOOL_CATALOG } = loader.loadModule("@liveagent/ui/lib/tools/builtinToolCatalog.ts");

async function sentPolicies(capabilities, configured) {
  let options;
  const client = createKBrainClient({
    baseUrl: "http://policy.test",
    fetch: async (url, init = {}) => {
      const path = new URL(url).pathname;
      if (path === "/v1/health") {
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
    options: canonicalRunOptions({
      effectiveWorkdir: "/w",
      runtime: {},
      getToolPolicies: () => configured,
    }),
  });
  return options?.tools?.policies ?? {};
}

test("the StartSession row in tool settings is a configurable policy", () => {
  const entry = BUILTIN_TOOL_CATALOG.find((item) => item.toolName === "StartSession");
  assert.ok(entry, "catalog entry added by this commit");
  assert.equal(entry.isReadOnly, false, "the settings page offers ask/allow/deny for it");
});

test("a StartSession deny/ask policy reaches K-brain when it has model_child_sessions", async () => {
  for (const policy of ["deny", "ask"]) {
    const policies = await sentPolicies({ model_child_sessions: 1 }, { StartSession: policy });
    assert.equal(
      policies.StartSession,
      policy,
      `user picked StartSession=${policy} in settings; K-brain received ${JSON.stringify(policies)}`,
    );
  }
});

test("backends without model_child_sessions never receive a StartSession policy", async () => {
  const policies = await sentPolicies({}, { StartSession: "deny", Bash: "ask" });
  assert.equal("StartSession" in policies, false);
  assert.equal(policies.Bash, "ask");
});
