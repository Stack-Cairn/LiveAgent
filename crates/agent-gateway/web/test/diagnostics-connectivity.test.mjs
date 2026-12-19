import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

// The WebUI reaches K-brain only through the Gateway. "Test connection" in
// provider settings (provider.probe) and the backend log tails of a diagnostics
// export (diagnostics.logs) both ride that channel; an older K-brain or desktop
// app must grey the button out and leave the bundle without backend logs.
function loadAdapter(file, client) {
  const loader = createWebModuleLoader({
    rootDir: fileURLToPath(new URL("../", import.meta.url)),
    mocks: {
      "../lib/gatewaySocket": { getGatewayWebSocketClient: () => client },
      "../lib/storage": { loadToken: () => "fixture" },
      "@liveagent/ui/i18n/namespaces/settings": {},
    },
  });
  return loader.loadModule(`src/agent-ui-adapters/${file}`);
}

const OLD_DESKTOP =
  "desktop app does not support connection diagnostics; update LiveAgent on the desktop";

const PROBE = {
  providerId: "provider-a",
  endpoint: "https://host:8443",
  addressClass: "private",
  proxy: { mode: "managed", route: "proxy", useSystemProxy: true },
  steps: [
    { name: "dns", ok: true, skipped: false, durationMs: 3, detail: "via proxy" },
    { name: "connect", ok: false, skipped: false, error: "connection refused", errorCode: "unreachable" },
    { name: "tls", ok: false, skipped: true },
    { name: "models", ok: false, skipped: true },
    { name: "chat", ok: false, skipped: true },
  ],
  ok: false,
};

test("the WebUI probes a provider with the discovery draft plus the chat model", async () => {
  const calls = [];
  const adapter = loadAdapter("providerSettings.tsx", {
    providerProbe: async (input) => {
      calls.push(input);
      return { available: true, probe: PROBE };
    },
  });
  const result = await adapter.probeProvider({
    providerId: "provider-a",
    type: "codex",
    requestFormat: "openai-completions",
    baseUrl: "https://host:8443/v1",
    apiKey: "",
    useSystemProxy: true,
    isFullUrl: false,
    modelsUrl: "https://host:8443/v1/models",
    customHeaders: [{ key: "X-Org", value: "acme" }],
    model: "gpt-test",
  });
  assert.deepEqual(calls, [
    {
      type: "codex",
      baseUrl: "https://host:8443/v1",
      apiKey: "",
      useSystemProxy: true,
      modelsUrl: "https://host:8443/v1/models",
      providerId: "provider-a",
      isFullUrl: false,
      customHeaders: [{ key: "X-Org", value: "acme" }],
      requestFormat: "openai-completions",
      model: "gpt-test",
    },
  ]);
  // A failed step is a result, not an exception.
  assert.equal(result.ok, false);
  assert.equal(result.addressClass, "private");
  assert.deepEqual(result.proxy, { mode: "managed", route: "proxy", useSystemProxy: true });
  assert.deepEqual(
    result.steps.map((step) => step.name),
    ["dns", "connect", "tls", "models", "chat"],
  );
  assert.equal(result.steps[1].errorCode, "unreachable");
});

test("an older K-brain and an older desktop app both read as an unsupported probe", async () => {
  const oldBackend = loadAdapter("providerSettings.tsx", {
    providerProbe: async () => ({ available: false }),
  });
  await assert.rejects(
    oldBackend.probeProvider({ type: "codex", baseUrl: "https://host/v1" }),
    (error) =>
      error.code === "provider_probe_unsupported" &&
      error.name === "ProviderProbeUnsupportedError",
  );

  const oldDesktop = loadAdapter("providerSettings.tsx", {
    providerProbe: async () => {
      throw new Error(OLD_DESKTOP);
    },
  });
  await assert.rejects(
    oldDesktop.probeProvider({ type: "codex", baseUrl: "https://host/v1" }),
    (error) => error.code === "provider_probe_unsupported",
  );

  // Any other failure keeps its own message, and a body without steps is refused.
  const offline = loadAdapter("providerSettings.tsx", {
    providerProbe: async () => {
      throw new Error("agent offline");
    },
  });
  await assert.rejects(
    offline.probeProvider({ type: "codex", baseUrl: "https://host/v1" }),
    (error) => error.message === "agent offline" && error.code === undefined,
  );
  const malformed = loadAdapter("providerSettings.tsx", {
    providerProbe: async () => ({ available: true, probe: { ok: true } }),
  });
  await assert.rejects(
    malformed.probeProvider({ type: "codex", baseUrl: "https://host/v1" }),
    /Malformed provider probe response/,
  );
});

test("probe availability tells 'no support' from 'could not check'", async (t) => {
  const answers = [true, false];
  const adapter = loadAdapter("providerSettings.tsx", {
    providerProbeAvailable: async () => answers.shift(),
  });
  assert.equal(await adapter.providerProbeAvailable(), true);
  assert.equal(await adapter.providerProbeAvailable(), false);

  // An older desktop app is a positive "no".
  const oldDesktop = loadAdapter("providerSettings.tsx", {
    providerProbeAvailable: async () => {
      throw new Error(OLD_DESKTOP);
    },
  });
  assert.equal(await oldDesktop.providerProbeAvailable(), false);

  // A check that failed is not an answer: the hook shows "could not check".
  const offline = loadAdapter("providerSettings.tsx", {
    providerProbeAvailable: async () => {
      throw new Error("agent offline");
    },
  });
  await assert.rejects(offline.providerProbeAvailable(), /agent offline/);

  // A check that never settles is cut off after five seconds.
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const hanging = loadAdapter("providerSettings.tsx", {
    providerProbeAvailable: () => new Promise(() => {}),
  });
  const pending = assert.rejects(hanging.providerProbeAvailable(), /Timed out checking/);
  t.mock.timers.tick(5_000);
  await pending;
  t.mock.timers.reset();
});

function diagnosticsClient(diagnosticsLogs) {
  return {
    getStatus: async () => ({ online: true, agent_version: "2.0.1" }),
    listHistory: async () => ({ total_count: 7 }),
    diagnosticsLogs,
  };
}

test("a WebUI diagnostics export carries the backend's redacted log tails", async () => {
  const adapter = loadAdapter(
    "diagnostics.ts",
    diagnosticsClient(async () => ({
      available: true,
      logs: {
        files: [
          { name: "k-brain.log", content: "model.request kind=unreachable\n", truncated: true, originalBytes: 859552 },
          { name: " k-brain.log.1 ", content: "older\n" },
          { name: "", content: "nameless" },
          { name: "binary.log", content: 42 },
          null,
        ],
      },
    })),
  );
  const facts = await adapter.collectHostDiagnostics();
  assert.equal(facts.host, "webui");
  assert.equal(facts.sessionCount, 7);
  assert.deepEqual(facts.logFiles, [
    {
      name: "k-brain.log",
      content: "model.request kind=unreachable\n",
      truncated: true,
      originalBytes: 859552,
    },
    { name: "k-brain.log.1", content: "older\n", truncated: false, originalBytes: 6 },
  ]);
});

test("an export without backend logs still succeeds", async () => {
  const cases = [
    async () => ({ available: false }),
    async () => ({ available: true, logs: { files: "nope" } }),
    async () => ({ available: true, logs: null }),
    async () => {
      throw new Error(OLD_DESKTOP);
    },
  ];
  for (const diagnosticsLogs of cases) {
    const facts = await loadAdapter(
      "diagnostics.ts",
      diagnosticsClient(diagnosticsLogs),
    ).collectHostDiagnostics();
    assert.deepEqual(facts.logFiles, []);
    assert.equal(facts.kbrain.connection.state, "connected");
  }
});
