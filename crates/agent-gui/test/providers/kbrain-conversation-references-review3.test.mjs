// Review (round 3) checks for useKBrainConversationReferencesSupported
// (src/lib/kbrain/conversationReferences.ts): retry backoff, its stop conditions, request
// counts under StrictMode / two instances / focus bursts / connection changes, and a
// mutation check that the round-2 regression test still fails when the retry is missing.
import assert from "node:assert/strict";
import test, { mock } from "node:test";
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

const health = (capabilities) =>
  Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities });

async function mountProbes(fetchKBrain, { count = 1, strict = false } = {}) {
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
  const probes = Array.from({ length: count }, (_, index) =>
    env.React.createElement(Probe, { key: index }),
  );
  const tree = strict ? env.React.createElement(env.React.StrictMode, null, ...probes) : probes;
  await env.act(async () => root.render(tree));
  await settle();
  const values = () => [...host.querySelectorAll("output")].map((node) => node.textContent);
  const connect = (port) =>
    env.act(async () =>
      runtimeConnection.setKBrainRuntimeConnection({
        baseUrl: `http://127.0.0.1:${port}`,
        token: "t",
        protocolVersion: "kbrain.agent.v1",
      }),
    );
  const unmount = async () => {
    await env.act(async () => root.unmount());
    host.remove();
  };
  return { env, host, values, tick, settle, connect, unmount };
}

test("review3 mutation: the round-2 regression scenario fails when no retry is scheduled", async () => {
  let reads = 0;
  mock.timers.enable({ apis: ["setTimeout", "setInterval", "Date"], now: Date.now() });
  // Simulates the pre-fix hook: every retry timer (2 s and longer) is dropped.
  const mockedSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = (callback, delay, ...args) =>
    delay >= 2_000 ? 0 : mockedSetTimeout(callback, delay, ...args);
  let probe;
  try {
    probe = await mountProbes(async () => {
      reads += 1;
      if (reads === 1) throw new Error("fetch failed: ECONNRESET");
      return health({ conversation_references: 1 });
    });
    for (let elapsed = 0; elapsed < 120_000; elapsed += 1_000) await probe.tick(1_000);
    assert.equal(reads, 1, "without the retry nothing reads again");
    assert.equal(probe.values()[0], "false", "the round-2 assertion (expects true) would fail");
    await probe.unmount();
  } finally {
    globalThis.setTimeout = mockedSetTimeout;
    mock.timers.reset();
    probe?.env.cleanup();
  }
});

test("review3: a backend that keeps failing is read at 2 s, 5 s, 15 s and then every 30 s, and never after unmount", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let reads = 0;
  const probe = await mountProbes(async () => {
    reads += 1;
    throw new Error("fetch failed");
  });
  try {
    for (let elapsed = 0; elapsed < 600_000; elapsed += 1_000) await probe.tick(1_000);
    // t = 0, 2, 7, 22, 52, 82, ..., 592 s
    assert.equal(reads, 23);
    assert.equal(probe.values()[0], "false");
    await probe.unmount();
    await probe.tick(600_000);
    assert.equal(reads, 23, "no read after unmount");
  } finally {
    mock.timers.reset();
    probe.env.cleanup();
  }
});

test("review3: StrictMode double mount and two hook instances share one retry chain of reads", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  let reads = 0;
  const probe = await mountProbes(
    async () => {
      reads += 1;
      throw new Error("fetch failed");
    },
    { count: 2, strict: true },
  );
  try {
    assert.equal(reads, 1, "four effect runs, one in-flight read");
    await probe.tick(2_000);
    assert.equal(reads, 2);
    await probe.tick(5_000);
    assert.equal(reads, 3);
    await probe.tick(15_000);
    assert.equal(reads, 4);
    await probe.unmount();
    await probe.tick(300_000);
    assert.equal(reads, 4);
  } finally {
    mock.timers.reset();
    probe.env.cleanup();
  }
});

test("review3: a connection change cancels the old retry chain and the new backend's failure does not inherit the old true", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const reads = [];
  const probe = await mountProbes((path) => {
    assert.equal(path, "/v1/health");
    const read = deferred();
    reads.push(read);
    return read.promise;
  });
  try {
    await probe.env.act(async () => reads[0].resolve(health({ conversation_references: 1 })));
    await probe.settle();
    assert.equal(probe.values()[0], "true");

    // New backend: its first read fails.
    await probe.connect(50011);
    assert.equal(reads.length, 2);
    await probe.env.act(async () => reads[1].reject(new Error("fetch failed")));
    await probe.settle();
    assert.equal(probe.values()[0], "false", "the old backend's true is not kept for the new one");

    // Retry pending (2 s); another connection change before it fires.
    await probe.tick(1_000);
    await probe.connect(50012);
    assert.equal(reads.length, 3, "the change reads at once");
    await probe.env.act(async () => reads[2].resolve(health({})));
    await probe.settle();
    await probe.tick(120_000);
    assert.equal(reads.length, 3, "the cancelled retry of the previous connection never fires");
    assert.equal(probe.values()[0], "false");
    await probe.unmount();
  } finally {
    mock.timers.reset();
    probe.env.cleanup();
  }
});

test("review3: focus bursts cost no request inside the cache window or while a read is in flight", async () => {
  mock.timers.enable({ apis: ["setTimeout", "Date"], now: 0 });
  const reads = [];
  const probe = await mountProbes(() => {
    const read = deferred();
    reads.push(read);
    return read.promise;
  });
  const focusBurst = () =>
    probe.env.act(async () => {
      for (let index = 0; index < 100; index += 1) window.dispatchEvent(new window.Event("focus"));
    });
  try {
    await focusBurst();
    assert.equal(reads.length, 1, "in-flight read is shared");
    await probe.env.act(async () => reads[0].reject(new Error("fetch failed")));
    await probe.settle();
    await focusBurst();
    assert.equal(reads.length, 2, "one burst after a failure is one read");
    await probe.env.act(async () => reads[1].resolve(health({ conversation_references: 1 })));
    await probe.settle();
    assert.equal(probe.values()[0], "true");
    await probe.tick(10_000);
    await focusBurst();
    assert.equal(reads.length, 2, "cached answer inside 30 s");
    await probe.tick(25_000);
    await focusBurst();
    assert.equal(reads.length, 3, "after the TTL one burst is one read");
    await probe.unmount();
  } finally {
    mock.timers.reset();
    probe.env.cleanup();
  }
});
