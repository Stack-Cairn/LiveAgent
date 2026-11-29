// Review (round 2) regression for useKBrainConversationReferencesSupported
// (src/lib/kbrain/conversationReferences.ts). The hook reads /v1/health on mount and on a
// backend connection change only. A failed read is reported as `false` and only drops the
// cache entry; nothing schedules another read. One transient failure (the backend busy or
// briefly unreachable while the connection object stays the same) therefore keeps the
// "@ → 会话" category hidden until the app reconnects to a different backend, even after
// the 30 s capability cache would have expired.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

test("a transient health failure does not hide conversation references for good", async () => {
  let reads = 0;
  const env = await createDomTestEnv({
    mocks: {
      "./transport": {
        fetchKBrain: async (path) => {
          assert.equal(path, "/v1/health");
          reads += 1;
          // The first read fails once (backend busy); every later one succeeds.
          if (reads === 1) throw new Error("fetch failed: ECONNRESET");
          return Response.json({
            status: "ok",
            version: "kbrain.agent.v1",
            capabilities: { conversation_references: 1 },
          });
        },
      },
    },
  });
  try {
    const { useKBrainConversationReferencesSupported } = env.loadModule(
      "src/lib/kbrain/conversationReferences.ts",
    );
    function Probe() {
      return env.React.createElement(
        "output",
        null,
        String(useKBrainConversationReferencesSupported()),
      );
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = env.createRoot(host);
    // Author's adjustment after the fix: the retry is a timer scheduled when the first
    // read fails, so the mocked clock has to be in place before the hook mounts. The
    // original enabled it afterwards and could not advance the already scheduled timer.
    const settle = async () => {
      for (let turn = 0; turn < 10; turn += 1) await Promise.resolve();
    };
    mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
    try {
      await env.act(async () => root.render(env.React.createElement(Probe)));
      await env.act(settle);
      assert.equal(reads, 1);
      assert.equal(host.textContent, "false", "the failed read counts as unsupported");

      // Two minutes pass with the same backend connection: well past the 30 s cache.
      for (let elapsed = 0; elapsed < 120_000; elapsed += 1_000) {
        await env.act(async () => {
          mock.timers.tick(1_000);
          await settle();
        });
      }
    } finally {
      mock.timers.reset();
    }
    await env.act(async () => new Promise((resolve) => setTimeout(resolve, 20)));

    assert.equal(
      host.textContent,
      "true",
      `the capability stayed false after one failed read (health reads: ${reads})`,
    );
    await env.act(async () => root.unmount());
    host.remove();
  } finally {
    env.cleanup?.();
  }
});
