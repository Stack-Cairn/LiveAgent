// "Test connection" in the provider editor runs K-brain's connectivity probe
// (POST /v1/settings/providers/{id|draft}/probe, capability provider_probe).
// The desktop sends the model discovery draft plus the model for the chat step,
// reads the answer into ProviderProbeResult and offers the test only when the
// backend announces the capability. The pure helpers decide what the result
// panel shows: the five steps in fixed order, their status and the hints.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const mocks = {
  "../../src-tauri/icons/custom/ccswitch.png": { default: "ccswitch.png" },
  "../../src-tauri/icons/custom/cherrystudio.png": { default: "cherrystudio.png" },
};

const loader = createTsModuleLoader({ mocks });
const { createKBrainClient } = loader.loadModule("src/lib/kbrain/client.ts");
const { supportsProviderProbe } = loader.loadModule("../agent-ui/src/lib/kbrain/health.ts");
const {
  PROVIDER_PROBE_ADDRESS_CLASS_LABEL_KEYS,
  PROVIDER_PROBE_HINT_KEYS,
  PROVIDER_PROBE_ROUTE_LABEL_KEYS,
  PROVIDER_PROBE_STATUS_LABEL_KEYS,
  PROVIDER_PROBE_STEP_LABEL_KEYS,
  PROVIDER_PROBE_STEP_NAMES,
  PROVIDER_PROBE_UNSUPPORTED_CODE,
  formatProviderProbeDuration,
  isCertificateTrustError,
  isProviderProbeUnsupportedError,
  parseProviderProbeResult,
  pickProviderProbeModel,
  providerProbeHints,
  providerProbeStepStatus,
  providerProbeSteps,
} = loader.loadModule("../agent-ui/src/lib/providers/providerProbe.ts");
const { SETTINGS_EN_US } = loader.loadModule("../agent-ui/src/i18n/namespaces/settingsEnUS.ts");
const { SETTINGS_ZH_CN } = loader.loadModule("../agent-ui/src/i18n/namespaces/settingsZhCN.ts");

// The response body of contract section 1.3: TLS fails on an untrusted certificate.
const TLS_FAILURE = {
  providerId: "abc",
  endpoint: "https://host:8443",
  addressClass: "loopback",
  proxy: { mode: "managed", route: "direct", useSystemProxy: false },
  steps: [
    { name: "dns", ok: true, skipped: false, durationMs: 3, detail: "2 addresses" },
    { name: "connect", ok: true, skipped: false, durationMs: 12 },
    {
      name: "tls",
      ok: false,
      skipped: false,
      durationMs: 40,
      error: "x509: certificate signed by unknown authority",
      errorCode: "unreachable",
    },
    { name: "models", ok: false, skipped: true },
    { name: "chat", ok: false, skipped: true },
  ],
  ok: false,
};

const ALL_OK = {
  providerId: "abc",
  endpoint: "https://api.example.com",
  addressClass: "public",
  proxy: { mode: "managed", route: "proxy", useSystemProxy: true },
  tls: { version: "TLS 1.3", issuer: "CN=R11", subject: "CN=api.example.com" },
  steps: [
    { name: "dns", ok: true, skipped: false, durationMs: 3, detail: "via proxy" },
    { name: "connect", ok: true, skipped: false, durationMs: 12 },
    { name: "tls", ok: true, skipped: false, durationMs: 40 },
    { name: "models", ok: true, skipped: false, durationMs: 180, status: 200 },
    { name: "chat", ok: true, skipped: false, durationMs: 1420, status: 200 },
  ],
  ok: true,
};

function jsonResponse(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("the client posts the draft to the probe route without cache or extra headers", async () => {
  const calls = [];
  const client = createKBrainClient({
    baseUrl: "https://kbrain.test",
    fetch: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      return jsonResponse(TLS_FAILURE);
    },
  });
  const draft = {
    type: "codex",
    baseUrl: "https://host:8443/v1",
    apiKey: "key-a",
    useSystemProxy: false,
    model: "model-a",
  };
  assert.deepEqual(await client.probeProvider("saved/provider", draft), TLS_FAILURE);
  await client.probeProvider("  ", draft);
  await client.probeProvider(undefined, draft);

  assert.deepEqual(
    calls.map((call) => new URL(call.url).pathname),
    [
      "/v1/settings/providers/saved%2Fprovider/probe",
      "/v1/settings/providers/draft/probe",
      "/v1/settings/providers/draft/probe",
    ],
  );
  const { init } = calls[0];
  assert.equal(init.method, "POST");
  assert.equal(init.cache, "no-store");
  assert.deepEqual(JSON.parse(init.body), draft);
  const headers = new Headers(init.headers);
  // K-brain's CORS preflight allows only Authorization, Content-Type and Accept.
  assert.equal(headers.get("Cache-Control"), null);
  assert.deepEqual(
    [...headers.keys()].sort(),
    ["accept", "content-type"],
    "no header beyond the ones every K-brain request carries",
  );
  assert.ok(init.signal instanceof AbortSignal, "the probe is bounded by a client timeout");
  assert.equal(init.signal.aborted, false);
});

test("a refused probe request keeps the backend's message and status", async () => {
  const client = createKBrainClient({
    baseUrl: "https://kbrain.test",
    fetch: async () => jsonResponse({ error: "provider base URL is invalid" }, 400),
  });
  await assert.rejects(
    client.probeProvider("draft", { type: "codex", baseUrl: "ftp://nope", apiKey: "" }),
    (error) => {
      assert.equal(error.message, "provider base URL is invalid");
      assert.equal(error.status, 400);
      return true;
    },
  );
});

test("a 404 without K-brain's error field means the backend has no probe route", async () => {
  const answer = (response) =>
    createKBrainClient({ baseUrl: "https://kbrain.test", fetch: async () => response() })
      .probeProvider("draft", { type: "codex", baseUrl: "https://host/v1", apiKey: "" })
      .then(
        () => assert.fail("the probe must fail"),
        (error) => error,
      );

  for (const response of [
    () => new Response("404 page not found\n", { status: 404 }),
    () => jsonResponse({ version: "kbrain.agent.v1" }, 404),
    () => jsonResponse({ error: "  " }, 404),
  ]) {
    const error = await answer(response);
    assert.equal(error.code, PROVIDER_PROBE_UNSUPPORTED_CODE);
    assert.equal(error.code, "provider_probe_unsupported", "the code both hosts use");
    assert.equal(error.status, 404);
    assert.equal(isProviderProbeUnsupportedError(error), true);
  }

  // K-brain's own 404 (unknown provider id) and other failures stay request failures.
  const unknownProvider = await answer(() => jsonResponse({ error: "provider not found" }, 404));
  assert.equal(unknownProvider.message, "provider not found");
  assert.equal(unknownProvider.code, undefined);
  assert.equal(isProviderProbeUnsupportedError(unknownProvider), false);
  const refused = await answer(() => jsonResponse({ error: "bad draft" }, 400));
  assert.equal(isProviderProbeUnsupportedError(refused), false);
  for (const other of [undefined, null, "provider_probe_unsupported", new Error("x"), {}]) {
    assert.equal(isProviderProbeUnsupportedError(other), false);
  }
});

test("the desktop adapter sends the discovery draft plus the model and reads the result", async () => {
  const requests = [];
  let capabilities = { provider_probe: 1, diagnostics_logs: 1, error_detail_stage: 1 };
  let healthStatus = 200;
  const server = createServer(async (req, res) => {
    let body = "";
    for await (const chunk of req) body += chunk;
    res.setHeader("Content-Type", "application/json");
    if (req.url === "/v1/health") {
      res.writeHead(healthStatus);
      res.end(JSON.stringify({ status: "ok", version: "kbrain.agent.v1", capabilities }));
      return;
    }
    requests.push({
      path: req.url,
      method: req.method,
      authorization: req.headers.authorization,
      body: JSON.parse(body),
    });
    if (requests.length === 3) {
      res.end(JSON.stringify({ version: "kbrain.agent.v1" }));
      return;
    }
    if (requests.length === 4) {
      res.writeHead(404);
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    if (requests.length === 5) {
      res.setHeader("Content-Type", "text/plain");
      res.writeHead(404);
      res.end("404 page not found\n");
      return;
    }
    res.end(JSON.stringify(requests.length === 1 ? TLS_FAILURE : ALL_OK));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const adapterLoader = createTsModuleLoader({ mocks });
  const runtime = adapterLoader.loadModule("src/lib/kbrain/runtimeConnection.ts");
  runtime.setKBrainRuntimeConnection({
    baseUrl,
    token: "runtime-token",
    protocolVersion: "kbrain.agent.v1",
  });
  const { probeProvider, providerProbeAvailable } = adapterLoader.loadModule(
    "src/agent-ui-adapters/providerSettings.tsx",
  );
  try {
    const input = {
      type: "codex",
      requestFormat: "openai-responses",
      baseUrl: "https://host:8443/v1",
      apiKey: "draft-secret",
      useSystemProxy: false,
      isFullUrl: false,
      modelsUrl: "https://host:8443/models",
      customHeaders: [{ key: "X-Client", value: "client" }],
      model: "model-a",
    };
    const failed = await probeProvider(input);
    assert.deepEqual(failed, TLS_FAILURE);
    const passed = await probeProvider({ ...input, providerId: "saved/provider", apiKey: "" });
    assert.equal(passed.ok, true);
    assert.equal(passed.tls.version, "TLS 1.3");

    assert.deepEqual(
      requests.map(({ path, method, authorization }) => ({ path, method, authorization })),
      [
        {
          path: "/v1/settings/providers/draft/probe",
          method: "POST",
          authorization: "Bearer runtime-token",
        },
        {
          path: "/v1/settings/providers/saved%2Fprovider/probe",
          method: "POST",
          authorization: "Bearer runtime-token",
        },
      ],
    );
    // Same body as model discovery (the whole input), with the chat model added.
    assert.deepEqual(requests[0].body, input);
    assert.deepEqual(requests[1].body, { ...input, providerId: "saved/provider", apiKey: "" });

    await assert.rejects(probeProvider(input), /Malformed provider probe response/);
    await assert.rejects(probeProvider(input), (error) => {
      assert.match(error.message, /not found/);
      assert.equal(error.code, undefined, "K-brain's own 404 is a request failure");
      return true;
    });
    await assert.rejects(probeProvider(input), (error) => {
      assert.equal(error.code, "provider_probe_unsupported", "a backend without the route");
      return true;
    });

    assert.equal(await providerProbeAvailable(), true);
    capabilities = { session_changes: 2 };
    assert.equal(await providerProbeAvailable(), false, "an older backend lacks the capability");
    capabilities = { provider_probe: "1" };
    assert.equal(await providerProbeAvailable(), false, "the capability is an integer");
    capabilities = { provider_probe: 2 };
    assert.equal(await providerProbeAvailable(), true, "later revisions keep the route");
    // A check that fails is not an answer: it rejects instead of reading as "unsupported".
    healthStatus = 503;
    await assert.rejects(providerProbeAvailable());
    healthStatus = 200;
    assert.equal(await providerProbeAvailable(), true, "the next check answers again");
  } finally {
    runtime.clearKBrainRuntimeConnection();
    await new Promise((resolve) => server.close(resolve));
  }
});

test("provider_probe is read from the health capabilities as a monotonic integer", () => {
  assert.equal(supportsProviderProbe({ capabilities: { provider_probe: 1 } }), true);
  assert.equal(supportsProviderProbe({ capabilities: { provider_probe: 3 } }), true);
  assert.equal(supportsProviderProbe({ capabilities: { provider_probe: 0 } }), false);
  assert.equal(supportsProviderProbe({ capabilities: { provider_probe: true } }), false);
  assert.equal(supportsProviderProbe({ capabilities: {} }), false);
});

test("a probe answer is read leniently, but a body without steps is refused", () => {
  assert.deepEqual(parseProviderProbeResult(TLS_FAILURE), TLS_FAILURE);
  assert.deepEqual(parseProviderProbeResult(ALL_OK), ALL_OK);

  const odd = parseProviderProbeResult({
    endpoint: "http://10.0.0.5:8080",
    addressClass: "carrier-grade",
    proxy: { mode: "standalone", route: "tunnel" },
    tls: "none",
    steps: [
      { name: "dns", ok: true, skipped: false, durationMs: "3" },
      { name: "quic", ok: true, skipped: false },
      "connect",
      { name: "tls", ok: false, skipped: true, error: "" },
    ],
  });
  assert.deepEqual(odd, {
    providerId: "",
    endpoint: "http://10.0.0.5:8080",
    addressClass: "unknown",
    proxy: { mode: "standalone", route: "direct", useSystemProxy: false },
    steps: [
      { name: "dns", ok: true, skipped: false },
      { name: "tls", ok: false, skipped: true },
    ],
    ok: true,
  });

  for (const body of [null, "ok", [], {}, { steps: "dns" }, { ok: true }]) {
    assert.throws(() => parseProviderProbeResult(body), /Malformed provider probe response/);
  }
});

test("the panel always lists the five steps in the contract's order", () => {
  assert.deepEqual(PROVIDER_PROBE_STEP_NAMES, ["dns", "connect", "tls", "models", "chat"]);
  assert.deepEqual(
    providerProbeSteps(TLS_FAILURE).map((step) => [step.name, providerProbeStepStatus(step)]),
    [
      ["dns", "ok"],
      ["connect", "ok"],
      ["tls", "failed"],
      ["models", "skipped"],
      ["chat", "skipped"],
    ],
  );
  // Out of order and incomplete: reordered, missing steps read as skipped.
  const partial = {
    steps: [
      { name: "chat", ok: false, skipped: false, error: "boom" },
      { name: "dns", ok: true, skipped: false },
    ],
  };
  assert.deepEqual(
    providerProbeSteps(partial).map((step) => [step.name, providerProbeStepStatus(step)]),
    [
      ["dns", "ok"],
      ["connect", "skipped"],
      ["tls", "skipped"],
      ["models", "skipped"],
      ["chat", "failed"],
    ],
  );
  // A skipped step never reads as failed, whatever `ok` says.
  assert.equal(providerProbeStepStatus({ ok: false, skipped: true }), "skipped");
  assert.equal(providerProbeStepStatus({ ok: true, skipped: true }), "skipped");
});

test("durations read as milliseconds below a second and seconds above", () => {
  assert.equal(formatProviderProbeDuration(0), "0 ms");
  assert.equal(formatProviderProbeDuration(3), "3 ms");
  assert.equal(formatProviderProbeDuration(12.6), "13 ms");
  assert.equal(formatProviderProbeDuration(999), "999 ms");
  assert.equal(formatProviderProbeDuration(1000), "1.0 s");
  assert.equal(formatProviderProbeDuration(1420), "1.4 s");
  assert.equal(formatProviderProbeDuration(30000), "30.0 s");
  for (const missing of [undefined, Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    assert.equal(formatProviderProbeDuration(missing), "");
  }
});

test("hints: LAN address through the app proxy, untrusted certificate, invalid proxy", () => {
  assert.deepEqual(providerProbeHints(ALL_OK), [], "a public address through the proxy is fine");
  assert.deepEqual(providerProbeHints(TLS_FAILURE), ["untrustedCertificate"]);

  const lan = (route, addressClass = "private") => ({
    ...ALL_OK,
    addressClass,
    proxy: { mode: "managed", route, useSystemProxy: route !== "direct" },
  });
  assert.deepEqual(providerProbeHints(lan("proxy")), ["lanViaProxy"]);
  assert.deepEqual(providerProbeHints(lan("direct")), []);
  assert.deepEqual(providerProbeHints(lan("proxy", "loopback")), []);
  assert.deepEqual(providerProbeHints(lan("proxy", "unknown")), []);
  assert.deepEqual(providerProbeHints(lan("invalid")), ["proxyInvalid"]);

  const tlsStep = (step) => ({
    ...TLS_FAILURE,
    steps: TLS_FAILURE.steps.map((item) => (item.name === "tls" ? { ...item, ...step } : item)),
  });
  assert.deepEqual(
    providerProbeHints(tlsStep({ error: "tls: failed to verify certificate: x509: expired" })),
    ["untrustedCertificate"],
  );
  assert.deepEqual(
    providerProbeHints(tlsStep({ error: "remote error: tls: handshake failure" })),
    [],
    "other handshake failures are not blamed on the trust store",
  );
  assert.deepEqual(
    providerProbeHints(tlsStep({ skipped: true })),
    [],
    "a skipped TLS step is not a certificate failure",
  );
  // A certificate text on another step (for example an HTTP error body) is not the TLS step.
  assert.deepEqual(
    providerProbeHints({
      ...ALL_OK,
      steps: ALL_OK.steps.map((item) =>
        item.name === "models" ? { ...item, ok: false, error: "invalid certificate id" } : item,
      ),
    }),
    [],
  );
  // Both at once, in display order.
  assert.deepEqual(
    providerProbeHints({ ...tlsStep({}), addressClass: "private", proxy: lan("proxy").proxy }),
    ["lanViaProxy", "untrustedCertificate"],
  );

  assert.equal(isCertificateTrustError("x509: certificate signed by unknown authority"), true);
  assert.equal(isCertificateTrustError("X509: bad"), true);
  assert.equal(isCertificateTrustError("dial tcp 10.0.0.5:443: connect: connection refused"), false);
  assert.equal(isCertificateTrustError(undefined), false);
});

test("the chat step uses the model open in the editor, else the first enabled one", () => {
  const order = ["a", "b", "c"];
  assert.equal(pickProviderProbeModel(order, new Set(["b", "c"])), "b");
  assert.equal(pickProviderProbeModel(order, new Set(["c", "a"])), "a", "list order decides");
  assert.equal(pickProviderProbeModel(order, new Set(["b"]), "c"), "c", "the open model wins");
  assert.equal(pickProviderProbeModel(order, new Set(["b"]), "  "), "b");
  assert.equal(pickProviderProbeModel(order, new Set(["b"]), null), "b");
  assert.equal(pickProviderProbeModel(order, new Set()), undefined, "the backend picks or skips");
  assert.equal(pickProviderProbeModel([], new Set(["ghost"])), undefined);
});

test("every label and hint of the result has a message in both locales", () => {
  const keys = [
    ...Object.values(PROVIDER_PROBE_STEP_LABEL_KEYS),
    ...Object.values(PROVIDER_PROBE_STATUS_LABEL_KEYS),
    ...Object.values(PROVIDER_PROBE_ADDRESS_CLASS_LABEL_KEYS),
    ...Object.values(PROVIDER_PROBE_ROUTE_LABEL_KEYS),
    ...Object.values(PROVIDER_PROBE_HINT_KEYS),
  ];
  assert.equal(new Set(keys).size, 5 + 3 + 4 + 3 + 3);
  for (const key of keys) {
    for (const [locale, table] of [
      ["en-US", SETTINGS_EN_US],
      ["zh-CN", SETTINGS_ZH_CN],
    ]) {
      assert.ok(table[key]?.trim(), `${locale} is missing ${key}`);
    }
  }
  assert.deepEqual(Object.keys(PROVIDER_PROBE_STEP_LABEL_KEYS), [...PROVIDER_PROBE_STEP_NAMES]);
  // The LAN hint names the switch it asks the user to turn off.
  assert.ok(
    SETTINGS_EN_US[PROVIDER_PROBE_HINT_KEYS.lanViaProxy].includes(
      SETTINGS_EN_US["settings.providerUseSystemProxy"],
    ),
  );
  assert.ok(
    SETTINGS_ZH_CN[PROVIDER_PROBE_HINT_KEYS.lanViaProxy].includes(
      SETTINGS_ZH_CN["settings.providerUseSystemProxy"],
    ),
  );
});
