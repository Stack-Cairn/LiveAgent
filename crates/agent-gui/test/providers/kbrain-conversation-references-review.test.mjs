// Review regressions for the conversation_references capability read
// (src/lib/kbrain/conversationReferences.ts): a health read that was started
// for an earlier backend connection must not decide the composer's answer
// after the connection changed and the new backend already answered.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function healthResponse(capabilities) {
  return Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities });
}

test("a late health failure from the previous connection does not override the new backend's capability", async () => {
  const reads = [];
  const env = await createDomTestEnv({
    mocks: {
      "./transport": {
        fetchKBrain: (path) => {
          assert.equal(path, "/v1/health");
          const read = deferred();
          reads.push(read);
          return read.promise;
        },
      },
    },
  });
  try {
    const runtimeConnection = env.loadModule("src/lib/kbrain/runtimeConnection.ts");
    const { useKBrainConversationReferencesSupported } = env.loadModule(
      "src/lib/kbrain/conversationReferences.ts",
    );
    const seen = [];
    function Probe() {
      const supported = useKBrainConversationReferencesSupported();
      seen.push(supported);
      return env.React.createElement("output", null, String(supported));
    }
    const host = document.createElement("div");
    document.body.append(host);
    const root = env.createRoot(host);
    await env.act(async () => root.render(env.React.createElement(Probe)));
    assert.equal(reads.length, 1, "mount reads the capability once");

    // The backend stops answering (read #1 hangs); the user restarts it
    // (restartKBrainBackend -> setKBrainRuntimeConnection) and the new
    // backend advertises the capability.
    await env.act(async () => {
      runtimeConnection.setKBrainRuntimeConnection({
        baseUrl: "http://127.0.0.1:50001",
        token: "t",
        protocolVersion: "kbrain.agent.v1",
      });
    });
    assert.equal(reads.length, 2, "the connection change starts a fresh read");
    await env.act(async () => {
      reads[1].resolve(healthResponse({ conversation_references: 1 }));
      await reads[1].promise;
    });
    assert.equal(host.textContent, "true", "the new backend supports conversation references");

    // The old process is killed; its hung request finally fails.
    await env.act(async () => {
      reads[0].reject(new Error("connection reset"));
      await reads[0].promise.catch(() => {});
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    assert.equal(
      host.textContent,
      "true",
      `the stale read of the replaced connection overwrote the answer (renders: ${seen.join(",")})`,
    );
    await env.act(async () => root.unmount());
  } finally {
    env.cleanup?.();
  }
});
