// The diagnostics bundle is an allowlist: these tests feed it a settings object
// full of synthetic secrets and user content and check what comes out.
import assert from "node:assert/strict";
import test from "node:test";
import { createRequire } from "node:module";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

// jszip is a dependency of the shared UI package, which writes the browser zip.
const JSZip = createRequire(new URL("../../../agent-ui/package.json", import.meta.url))("jszip");
const { loadModule } = createTsModuleLoader();
const bundleModule = loadModule("@liveagent/ui/lib/diagnostics/bundle.ts");
const { normalizeSettings } = loadModule("@liveagent/ui/lib/settings/index.ts");
const {
  buildDiagnosticsBundle,
  copyDiagnosticsSummary,
  createDiagnosticsZip,
  diagnosticsFileName,
  tailText,
  DIAGNOSTICS_LOG_BUDGET_BYTES,
  requestDiagnosticsExport,
  subscribeDiagnosticsExportRequests,
} = bundleModule;

const HOME = "/Users/fixture-user";
const LEAKS = [
  "sk-fixture-provider-key-0123456789",
  "hunter2-password",
  "ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "mcp-header-secret-value",
  "ssh-host-secret-password",
  "SECRET SYSTEM PROMPT TEXT",
  "private conversation text",
  "fixture.person@example.com",
  "fixture-user",
  "--token",
];

function fixtureSettings() {
  const settings = normalizeSettings({});
  settings.customProviders = [
    {
      ...settings.customProviders[0],
      id: "fake-openai",
      name: "Fake OpenAI-compatible",
      type: "openai",
      baseUrl: "http://user:hunter2-password@127.0.0.1:18080/v1?api_key=sk-fixture-provider-key-0123456789",
      apiKey: "sk-fixture-provider-key-0123456789",
      apiKeyConfigured: true,
      customHeaders: [{ key: "X-Org", value: "hunter2-password" }],
      models: [{ id: "fake-model-a" }, { id: "fake-model-b" }],
      activeModels: ["fake-model-a"],
    },
  ];
  settings.selectedModel = { customProviderId: "fake-openai", model: "fake-model-a" };
  settings.mcp = {
    ...settings.mcp,
    servers: [
      {
        id: "files",
        enabled: true,
        transport: "stdio",
        command: `${HOME}/bin/mcp-files --token ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb`,
        args: ["--token", "ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"],
        env: { GITHUB_TOKEN: "ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" },
        headers: {},
        url: "",
        timeoutMs: 30000,
      },
      {
        id: "remote",
        enabled: true,
        transport: "http",
        command: "",
        url: "https://mcp.example.test/path?key=mcp-header-secret-value",
        headers: { Authorization: "Bearer mcp-header-secret-value" },
        env: {},
      },
      { id: "disabled", enabled: false, transport: "http", command: "", url: "https://off.example.test" },
    ],
    selected: ["files"],
  };
  settings.ssh = {
    ...settings.ssh,
    hosts: [{ id: "h1", name: "box", host: "10.0.0.2", user: "fixture-user", password: "ssh-host-secret-password" }],
  };
  settings.agents = [{ id: "a1", name: "Template", systemPrompt: "SECRET SYSTEM PROMPT TEXT" }];
  settings.system = {
    ...settings.system,
    workspaceProjects: [
      ...settings.system.workspaceProjects,
      { id: "p1", name: "proj", path: `${HOME}/code/proj`, kind: "managed" },
    ],
  };
  return settings;
}

function fixtureInput(overrides = {}) {
  return {
    generatedAt: new Date("2026-03-04T05:06:07Z"),
    host: "desktop",
    app: { version: "1.2.3-beta.1", channel: "prerelease", os: "macos", osVersion: "15.1", arch: "aarch64" },
    kbrain: {
      health: {
        legacy: false,
        protocol: { name: "kbrain", major: 1, minor: 4 },
        build: { version: "0.9.0", channel: "stable" },
        startupContract: 2,
        instanceId: "inst-1",
        capabilityRevision: 7,
        capabilities: { sessions: true, mcp: true },
      },
      connection: {
        state: "connected",
        endpoint: "http://127.0.0.1:47000/api?token=sk-fixture-provider-key-0123456789",
        latencyMs: 4.2,
      },
    },
    settings: fixtureSettings(),
    sessionCount: 12,
    recentErrors: [
      {
        at: Date.UTC(2026, 2, 4, 5, 0, 0),
        level: "error",
        source: "window.onerror",
        message: `fetch failed Authorization: Bearer sk-fixture-provider-key-0123456789`,
      },
      {
        at: Date.UTC(2026, 2, 4, 5, 0, 2),
        level: "error",
        source: "console",
        message: `cannot read ${HOME}/x.ts shared by fixture.person@example.com`,
      },
    ],
    appLog: [
      { at: Date.UTC(2026, 2, 4, 5, 0, 1), level: "warn", source: "console", message: "slow render 120ms" },
    ],
    logFiles: [
      {
        name: "k-brain.log",
        content: `boot ok\nload ${HOME}/.liveagent/config token=ghp_bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb\nready\n`,
        truncated: false,
        originalBytes: 120,
      },
      { name: "../escape.log", content: "x\n", truncated: false, originalBytes: 2 },
    ],
    homeDirs: [HOME],
    dataRoot: `${HOME}/.liveagent`,
    ...overrides,
  };
}

test("bundle lists the expected files and leaks nothing from the fixture", () => {
  const bundle = buildDiagnosticsBundle(fixtureInput());
  const paths = bundle.files.map((file) => file.path);
  assert.deepEqual(paths, [
    "README.txt",
    "summary.txt",
    "app.json",
    "kbrain/health.json",
    "kbrain/connection.json",
    "settings.json",
    "providers.json",
    "mcp.json",
    "workspaces.json",
    "errors.json",
    "logs/app.log",
    "logs/k-brain.log",
    "logs/.._escape.log",
    "logs/index.json",
  ]);
  assert.equal(bundle.fileName, "liveagent-diagnostics-20260304-050607.zip");
  for (const file of bundle.files) {
    for (const leak of LEAKS) {
      assert.ok(!file.content.includes(leak), `${file.path} leaked ${leak}\n${file.content}`);
    }
    assert.equal(file.bytes, new TextEncoder().encode(file.content).length, file.path);
  }
  for (const leak of LEAKS) assert.ok(!bundle.summary.includes(leak), `summary leaked ${leak}`);
  assert.ok(bundle.redactions.homePath > 0);
  assert.ok(bundle.redactions.authHeader > 0);
  assert.ok(bundle.redactions.email > 0);
});

test("bundle keeps the facts a bug report needs", () => {
  const bundle = buildDiagnosticsBundle(fixtureInput());
  const file = (path) => bundle.files.find((entry) => entry.path === path).content;
  const app = JSON.parse(file("app.json"));
  assert.equal(app.version, "1.2.3-beta.1");
  assert.equal(app.arch, "aarch64");
  assert.equal(app.dataRoot, "~/.liveagent");

  const health = JSON.parse(file("kbrain/health.json"));
  assert.equal(health.available, true);
  assert.equal(health.build.version, "0.9.0");
  assert.deepEqual(health.capabilities, { sessions: true, mcp: true });

  const connection = JSON.parse(file("kbrain/connection.json"));
  assert.equal(connection.state, "connected");
  assert.equal(connection.endpoint, "http://127.0.0.1:47000");

  const [provider] = JSON.parse(file("providers.json"));
  assert.equal(provider.endpoint, "http://127.0.0.1:18080/v1");
  assert.deepEqual(provider.models, ["fake-model-a", "fake-model-b"]);
  assert.equal(provider.apiKeyConfigured, true);
  assert.deepEqual(provider.customHeaderNames, ["X-Org"]);
  assert.ok(!("apiKey" in provider));

  const mcp = JSON.parse(file("mcp.json"));
  assert.deepEqual(
    mcp.servers.map((server) => server.id),
    ["files", "remote"],
    "only enabled servers",
  );
  assert.equal(mcp.servers[0].command, "mcp-files");
  assert.deepEqual(mcp.servers[0].envNames, ["GITHUB_TOKEN"]);
  assert.equal(mcp.servers[1].endpoint, "https://mcp.example.test");
  assert.deepEqual(mcp.servers[1].headerNames, ["Authorization"]);

  const workspaces = JSON.parse(file("workspaces.json"));
  assert.equal(workspaces.sessions, 12);
  assert.ok(workspaces.workspaces >= 1);

  const settings = JSON.parse(file("settings.json"));
  assert.equal(settings.counts.sshHosts, 1);
  assert.equal(settings.counts.promptTemplates, 1);
  assert.deepEqual(settings.selectedModel, { providerId: "fake-openai", model: "fake-model-a" });

  assert.equal(JSON.parse(file("errors.json")).length, 2);
  assert.match(file("logs/k-brain.log"), /ready/);
  assert.match(bundle.summary, /App: 1\.2\.3-beta\.1 \(prerelease\) \[desktop\]/);
  assert.match(bundle.summary, /K-brain: 0\.9\.0 \(stable\)/);
  assert.match(bundle.summary, /Backend: connected \(4 ms\)/);
  assert.match(bundle.summary, /Providers: 1 \(openai:2\)/);
  assert.match(bundle.summary, /Sessions: 12/);
});

test("log text is bounded by the bundle budget and cut on a line boundary", () => {
  const line = "2026-03-04 INFO steady state line with some padding text\n";
  const big = line.repeat(Math.ceil((DIAGNOSTICS_LOG_BUDGET_BYTES * 1.5) / line.length));
  const bundle = buildDiagnosticsBundle(
    fixtureInput({
      logFiles: [
        { name: "k-brain.log", content: big, truncated: false, originalBytes: big.length },
        { name: "k-brain.log.1", content: big, truncated: false, originalBytes: big.length },
      ],
    }),
  );
  const logBytes = bundle.files
    .filter((file) => file.path.startsWith("logs/") && file.path !== "logs/index.json")
    .reduce((sum, file) => sum + file.bytes, 0);
  assert.ok(logBytes <= DIAGNOSTICS_LOG_BUDGET_BYTES, `${logBytes} > budget`);
  const main = bundle.files.find((file) => file.path === "logs/k-brain.log");
  assert.ok(main.content.startsWith("2026-03-04 INFO"), "starts on a full line");
  const older = bundle.files.find((file) => file.path === "logs/k-brain.log.1");
  assert.ok(!older || older.bytes <= line.length, "the older log only gets what is left");
  const index = JSON.parse(bundle.files.find((file) => file.path === "logs/index.json").content);
  assert.equal(index[0].truncated, true);

  const tail = tailText("ab\ncd\nef", 4);
  assert.deepEqual(tail, { text: "ef", truncated: true });
  assert.deepEqual(tailText("short", 100), { text: "short", truncated: false });
});

test("missing settings and an unreachable backend still produce a valid bundle", () => {
  const bundle = buildDiagnosticsBundle(
    fixtureInput({
      host: "webui",
      settings: null,
      sessionCount: null,
      logFiles: [],
      kbrain: { health: null, healthError: "timeout", connection: { state: "unreachable", error: "timeout" } },
    }),
  );
  const paths = bundle.files.map((file) => file.path);
  assert.ok(!paths.includes("settings.json"));
  assert.ok(!paths.includes("logs/index.json"));
  assert.deepEqual(JSON.parse(bundle.files.find((f) => f.path === "kbrain/health.json").content), {
    available: false,
    error: "timeout",
  });
  assert.match(bundle.summary, /Backend: unreachable - timeout/);
});

test("errors scrubbed at capture time still show up in the redaction tally", () => {
  const { createDiagnosticsCapture } = loadModule("@liveagent/ui/lib/diagnostics/recentErrors.ts");
  const printed = [];
  const fakeConsole = { error: (...args) => printed.push(args), warn: (...args) => printed.push(args) };
  const capture = createDiagnosticsCapture({ console: fakeConsole }, () => 1000);
  try {
    fakeConsole.error(
      "GET https://api.example.test/v1/models?api_key=sk-fixture-provider-key-0123456789",
      { headers: { Authorization: "Bearer sk-fixture-provider-key-0123456789" } },
    );
    fakeConsole.warn(`scan failed at ${HOME}/projects/demo for fixture.person@example.com`);
    assert.equal(printed.length, 2, "the original console still receives the call");
    const [error] = capture.errors();
    assert.ok(!error.message.includes("sk-fixture-provider-key"), error.message);
    assert.ok(error.redactions.secretField >= 1, "structured header counted");
    assert.ok(!capture.log()[1].message.includes("fixture-user"));

    const bundle = buildDiagnosticsBundle(
      fixtureInput({ recentErrors: capture.errors(), appLog: capture.log(), logFiles: [] }),
    );
    const baseline = buildDiagnosticsBundle(
      fixtureInput({
        recentErrors: capture.errors().map(({ redactions: _r, ...entry }) => entry),
        appLog: capture.log().map(({ redactions: _r, ...entry }) => entry),
        logFiles: [],
      }),
    );
    const total = (counts) => Object.values(counts).reduce((sum, n) => sum + n, 0);
    assert.ok(total(bundle.redactions) > total(baseline.redactions), "capture counts are merged");
    assert.ok(bundle.redactions.email >= 1 && bundle.redactions.homePath >= 1);
    const errorsJson = bundle.files.find((file) => file.path === "errors.json").content;
    assert.ok(!errorsJson.includes("redactions"), "the capture tally is not exported");
    for (const file of bundle.files) {
      for (const leak of LEAKS) assert.ok(!file.content.includes(leak), `${file.path} leaks ${leak}`);
    }
  } finally {
    capture.dispose();
  }
  assert.equal(typeof fakeConsole.error, "function");
});

test("zip contains exactly the previewed files with identical content", async () => {
  const bundle = buildDiagnosticsBundle(fixtureInput());
  const bytes = await createDiagnosticsZip(bundle);
  const zip = await JSZip.loadAsync(bytes);
  const names = Object.values(zip.files)
    .filter((entry) => !entry.dir)
    .map((entry) => entry.name);
  assert.deepEqual(names.sort(), bundle.files.map((file) => file.path).sort());
  for (const file of bundle.files) {
    assert.equal(await zip.file(file.path).async("string"), file.content, file.path);
  }
});

test("copy summary writes the redacted summary to an injected clipboard only", async () => {
  const bundle = buildDiagnosticsBundle(fixtureInput());
  const writes = [];
  const fakeClipboard = { writeText: async (text) => void writes.push(text) };
  assert.equal(await copyDiagnosticsSummary(bundle, fakeClipboard), true);
  assert.deepEqual(writes, [bundle.summary]);
  for (const leak of LEAKS) assert.ok(!writes[0].includes(leak), `clipboard got ${leak}`);
  // No clipboard available (null skips the navigator default): reports failure instead of throwing.
  assert.equal(await copyDiagnosticsSummary(bundle, null), false);
});

test("export requests reach every subscriber until it unsubscribes", () => {
  let calls = 0;
  const unsubscribe = subscribeDiagnosticsExportRequests(() => {
    calls += 1;
  });
  requestDiagnosticsExport();
  unsubscribe();
  requestDiagnosticsExport();
  assert.equal(calls, 1);
  assert.equal(diagnosticsFileName(new Date("2026-12-31T23:59:58Z")), "liveagent-diagnostics-20261231-235958.zip");
});

// --- Connectivity facts: selected provider, proxy status, probes, failed turns ---

const PROXY_LEAKS = ["proxy-user-fixture", "proxy-pass-fixture"];

function assertNoLeak(bundle, leaks) {
  for (const leak of leaks) {
    for (const file of bundle.files) {
      assert.ok(!file.content.includes(leak), `${file.path} leaked ${leak}\n${file.content}`);
    }
    assert.ok(!bundle.summary.includes(leak), `summary leaked ${leak}\n${bundle.summary}`);
  }
}

function withProvider(patch, proxyPatch = {}) {
  const settings = fixtureSettings();
  settings.customProviders = [{ ...settings.customProviders[0], ...patch }];
  settings.system = {
    ...settings.system,
    systemProxy: {
      enabled: true,
      type: "socks5",
      host: "10.0.0.1",
      port: 1080,
      username: "proxy-user-fixture",
      password: "proxy-pass-fixture",
      ...proxyPatch,
    },
  };
  return settings;
}

const fileOf = (bundle, path) => bundle.files.find((entry) => entry.path === path)?.content;

test("summary names the selected model's provider, its endpoint and the address class", () => {
  const bundle = buildDiagnosticsBundle(fixtureInput());
  assert.match(bundle.summary, /^Default model: fake-model-a \(provider fake-openai\)$/m);
  assert.match(
    bundle.summary,
    /^Provider: type=openai endpoint=http:\/\/127\.0\.0\.1:18080\/v1 address=loopback useSystemProxy=(true|false)$/m,
  );
  assert.match(bundle.summary, /^App proxy: /m);
  assert.ok(!/^Hint:/m.test(bundle.summary), "a loopback endpoint gets no proxy hint");

  const unset = fixtureSettings();
  unset.selectedModel = undefined;
  assert.match(
    buildDiagnosticsBundle(fixtureInput({ settings: unset })).summary,
    /^Default model: not set$/m,
  );
  const dangling = fixtureSettings();
  dangling.selectedModel = { customProviderId: "gone", model: "m" };
  assert.match(
    buildDiagnosticsBundle(fixtureInput({ settings: dangling })).summary,
    /^Default model: set \(provider not found\)$/m,
  );
});

test("the host proxy status goes into settings.json and the summary without credentials", () => {
  const bundle = buildDiagnosticsBundle(
    fixtureInput({
      settings: withProvider({}),
      proxy: {
        state: "enabled",
        kind: "socks5",
        target: "10.0.0.1:1080",
        authConfigured: true,
        // A host bug that sends more than the contract allows must not reach the bundle.
        username: "proxy-user-fixture",
        password: "proxy-pass-fixture",
        url: "socks5h://proxy-user-fixture:proxy-pass-fixture@10.0.0.1:1080",
      },
    }),
  );
  assert.deepEqual(JSON.parse(fileOf(bundle, "settings.json")).proxy, {
    source: "host",
    state: "enabled",
    kind: "socks5",
    target: "10.0.0.1:1080",
    authConfigured: true,
  });
  assert.match(bundle.summary, /^App proxy: enabled socks5 10\.0\.0\.1:1080 \(auth configured\)$/m);
  assertNoLeak(bundle, PROXY_LEAKS);

  const invalid = buildDiagnosticsBundle(
    fixtureInput({
      settings: withProvider({ useSystemProxy: true }),
      proxy: { state: "invalid", reason: "bad port" },
    }),
  );
  assert.deepEqual(JSON.parse(fileOf(invalid, "settings.json")).proxy, {
    source: "host",
    state: "invalid",
    reason: "bad port",
  });
  assert.match(invalid.summary, /^App proxy: invalid - bad port$/m);
  assert.match(invalid.summary, /^Hint: .*app proxy configuration is invalid/m);
  assertNoLeak(invalid, PROXY_LEAKS);
});

test("without a host answer the saved proxy settings are described, still without credentials", () => {
  const bundle = buildDiagnosticsBundle(fixtureInput({ host: "webui", settings: withProvider({}) }));
  assert.deepEqual(JSON.parse(fileOf(bundle, "settings.json")).proxy, {
    source: "settings",
    state: "enabled",
    kind: "socks5",
    target: "10.0.0.1:1080",
    authConfigured: true,
  });
  assert.match(
    bundle.summary,
    /^App proxy: enabled socks5 10\.0\.0\.1:1080 \(auth configured\) \[from settings\]$/m,
  );
  assertNoLeak(bundle, PROXY_LEAKS);

  const off = buildDiagnosticsBundle(
    fixtureInput({ settings: withProvider({}, { enabled: false }) }),
  );
  assert.deepEqual(JSON.parse(fileOf(off, "settings.json")).proxy, {
    source: "settings",
    state: "disabled",
  });
  assertNoLeak(off, PROXY_LEAKS);
});

test("a LAN endpoint that uses the app proxy gets one hint line", () => {
  const lan = { baseUrl: "http://192.168.1.20:8000/v1", useSystemProxy: true };
  const enabled = { state: "enabled", kind: "http", target: "127.0.0.1:7890", authConfigured: false };
  const hinted = buildDiagnosticsBundle(
    fixtureInput({ settings: withProvider(lan), proxy: enabled }),
  );
  assert.match(
    hinted.summary,
    /^Provider: type=openai endpoint=http:\/\/192\.168\.1\.20:8000\/v1 address=private useSystemProxy=true$/m,
  );
  assert.equal(hinted.summary.split("\n").filter((line) => line.startsWith("Hint:")).length, 1);
  assert.match(hinted.summary, /^Hint: requests to this LAN address are routed through the app proxy/m);

  const cases = [
    // The switch is off: the request goes direct.
    [{ ...lan, useSystemProxy: false }, enabled],
    // The app proxy is off: "use system proxy" has nothing to route through.
    [lan, { state: "disabled" }],
    // A public endpoint through the proxy is the normal case.
    [{ baseUrl: "https://api.example.test/v1", useSystemProxy: true }, enabled],
  ];
  for (const [provider, proxy] of cases) {
    const summary = buildDiagnosticsBundle(
      fixtureInput({ settings: withProvider(provider), proxy }),
    ).summary;
    assert.ok(!/^Hint:/m.test(summary), `${JSON.stringify(provider)}\n${summary}`);
  }
});

test("the summary carries the last five errors at up to 500 characters and stays short", () => {
  const recentErrors = Array.from({ length: 9 }, (_, index) => ({
    at: Date.UTC(2026, 2, 4, 5, 0, index),
    level: "error",
    source: "console",
    message: `failure-${index} line one\nline two ${"x".repeat(900)}`,
  }));
  const bundle = buildDiagnosticsBundle(fixtureInput({ recentErrors }));
  const lines = bundle.summary.split("\n");
  const errorLines = lines.filter((line) => /^ {2}- .* \[console\] failure-\d/.test(line));
  assert.equal(errorLines.length, 5);
  assert.deepEqual(
    errorLines.map((line) => line.match(/failure-(\d)/)[1]),
    ["4", "5", "6", "7", "8"],
  );
  for (const line of errorLines) {
    assert.match(line, /failure-\d line one line two x+…$/, "newlines are flattened");
    const message = line.slice(line.indexOf("failure-"));
    assert.equal(message.length, 501, "500 characters and the ellipsis");
  }
  assert.match(bundle.summary, /^Recent errors: 9$/m);
  assert.ok(lines.length < 100, `summary has ${lines.length} lines`);
  // The full text is still in errors.json.
  assert.equal(JSON.parse(fileOf(bundle, "errors.json")).length, 9);
});

test("failed turns lead the summary and other errors come from around the last one", () => {
  const failedAt = Date.UTC(2026, 2, 4, 5, 30, 0);
  const minute = 60_000;
  const error = (at, source, message) => ({ at, level: "error", source, message });
  const recentErrors = [
    error(failedAt - 60 * minute, "turn", "turn-0"),
    error(failedAt - 50 * minute, "turn", "turn-1"),
    error(failedAt - 40 * minute, "turn", "turn-2"),
    error(failedAt - 11 * minute, "console", "too-early"),
    error(failedAt - 9 * minute, "console", "before"),
    error(failedAt, "turn", "turn-3"),
    // Console noise after the failure: one message repeated, then a late one.
    ...Array.from({ length: 30 }, (_, index) => error(failedAt + 1000 + index, "console", "noise")),
    error(failedAt + 2 * minute, "console", "too-late"),
  ];
  const bundle = buildDiagnosticsBundle(fixtureInput({ recentErrors }));
  const listed = bundle.summary
    .split("\n")
    .filter((line) => /^ {2}- .* \[(turn|console)\] /.test(line))
    .map((line) => line.replace(/^ {2}- \S+ /, ""));
  assert.deepEqual(listed, [
    "[turn] turn-1",
    "[turn] turn-2",
    "[turn] turn-3",
    "[console] before",
    "[console] noise (x30)",
  ]);
  assert.match(bundle.summary, new RegExp(`^Recent errors: ${recentErrors.length}$`, "m"));
});

function probeResult(overrides = {}) {
  return {
    providerId: "fake-openai",
    endpoint: "https://llm.example.test:8443",
    addressClass: "public",
    proxy: { mode: "managed", route: "direct", useSystemProxy: false },
    steps: [
      { name: "dns", ok: true, skipped: false, durationMs: 3, detail: "2 addresses" },
      { name: "connect", ok: true, skipped: false, durationMs: 12 },
      {
        name: "tls",
        ok: false,
        skipped: false,
        durationMs: 40,
        error: `x509: certificate signed by unknown authority ${"y".repeat(400)}`,
        errorCode: "unreachable",
      },
      { name: "models", ok: false, skipped: true },
      { name: "chat", ok: false, skipped: true },
    ],
    ok: false,
    ...overrides,
  };
}

test("probe results become one file per provider and one summary line each", () => {
  const at = Date.UTC(2026, 2, 4, 5, 1, 0);
  const bundle = buildDiagnosticsBundle(
    fixtureInput({
      probeResults: [
        { providerId: "fake-openai", at, result: probeResult() },
        {
          providerId: "../we ird/id",
          at,
          result: probeResult({
            providerId: "../we ird/id",
            ok: true,
            tls: { version: "TLS 1.3", subject: "CN=llm.example.test" },
            steps: [
              { name: "dns", ok: true, skipped: false },
              { name: "connect", ok: true, skipped: false },
              { name: "tls", ok: true, skipped: false },
              { name: "models", ok: true, skipped: false, status: 200 },
              { name: "chat", ok: true, skipped: false, status: 200 },
            ],
          }),
        },
        // Sanitising must not make two providers share a file.
        { providerId: "_we_ird_id", at, result: probeResult({ providerId: "_we_ird_id" }) },
        {
          providerId: "http-fail",
          at,
          result: probeResult({
            providerId: "http-fail",
            steps: [
              { name: "dns", ok: true, skipped: false },
              { name: "connect", ok: true, skipped: false },
              { name: "tls", ok: false, skipped: true },
              {
                name: "models",
                ok: false,
                skipped: false,
                status: 401,
                error: "401 Unauthorized: key sk-fixture-provider-key-0123456789 rejected",
              },
              { name: "chat", ok: false, skipped: true },
            ],
          }),
        },
      ],
    }),
  );
  const probePaths = bundle.files.map((file) => file.path).filter((path) => path.startsWith("providers/"));
  assert.deepEqual(probePaths, [
    "providers/fake-openai-probe.json",
    "providers/_we_ird_id-probe.json",
    "providers/_we_ird_id-2-probe.json",
    "providers/http-fail-probe.json",
  ]);
  for (const path of probePaths) {
    assert.match(path, /^providers\/[A-Za-z0-9_-][A-Za-z0-9._-]*$/, "accepted by the native zip writer");
  }
  const first = JSON.parse(fileOf(bundle, "providers/fake-openai-probe.json"));
  assert.equal(first.recordedAt, "2026-03-04T05:01:00.000Z");
  assert.equal(first.endpoint, "https://llm.example.test:8443");
  assert.equal(first.steps[2].name, "tls");
  assert.equal(first.ok, false);

  assert.match(bundle.summary, /^Connection probes: 4$/m);
  const tlsLine = bundle.summary
    .split("\n")
    .find((line) => line.startsWith("  - fake-openai @ 2026-03-04T05:01:00.000Z: failed at tls - x509"));
  assert.ok(tlsLine, bundle.summary);
  assert.ok(tlsLine.endsWith("…"), "the step error is clipped");
  assert.equal(tlsLine.slice(tlsLine.indexOf("x509")).length, 201);
  assert.match(bundle.summary, /: ok$/m);
  assert.match(bundle.summary, /^ {2}- http-fail @ .*: failed at models HTTP 401 - 401 Unauthorized/m);
  for (const file of bundle.files) {
    for (const leak of LEAKS) assert.ok(!file.content.includes(leak), `${file.path} leaked ${leak}`);
  }
  for (const leak of LEAKS) assert.ok(!bundle.summary.includes(leak), `summary leaked ${leak}`);

  // No probes: no files, no summary section.
  const none = buildDiagnosticsBundle(fixtureInput());
  assert.ok(!none.files.some((file) => file.path.startsWith("providers/")));
  assert.ok(!none.summary.includes("Connection probes"));
});

test("record() scrubs before it clips, so a key cut by the length limit cannot survive", () => {
  const { createDiagnosticsCapture } = loadModule("@liveagent/ui/lib/diagnostics/recentErrors.ts");
  const fakeConsole = { error() {}, warn() {} };
  const capture = createDiagnosticsCapture({ console: fakeConsole }, () => 2000);
  try {
    // The key starts 8 characters before the 2000 character limit.
    const key = "sk-fixture-provider-key-0123456789";
    capture.record({ level: "error", source: "turn", message: `${"a".repeat(1991)} ${key} tail` });
    fakeConsole.error(`${"b".repeat(1991)} ${key} tail`);
    const entries = capture.errors();
    assert.equal(entries.length, 2);
    for (const entry of entries) {
      assert.ok(!entry.message.includes("sk-fixt"), entry.message.slice(-40));
      assert.ok(entry.message.length <= 2001, `${entry.message.length} characters`);
    }
    assert.equal(entries[0].source, "turn");
    assert.equal(entries[0].at, 2000);
  } finally {
    capture.dispose();
  }
});

test("file previews are clipped for display only: logs from the end, the rest from the start", () => {
  const { diagnosticsFilePreview, DIAGNOSTICS_PREVIEW_MAX_CHARS } = bundleModule;
  assert.ok(DIAGNOSTICS_PREVIEW_MAX_CHARS >= 16 * 1024);
  assert.deepEqual(diagnosticsFilePreview({ path: "app.json", content: "{}\n" }), {
    text: "{}\n",
    clipped: "none",
  });
  const lines = Array.from({ length: 40 }, (_, index) => `line ${String(index).padStart(2, "0")}`).join("\n");
  const log = diagnosticsFilePreview({ path: "logs/k-brain.log", content: lines }, 30);
  assert.equal(log.clipped, "tail");
  assert.ok(log.text.endsWith("line 39"), log.text);
  assert.ok(log.text.startsWith("line "), "starts on a full line");
  assert.ok(log.text.length <= 30);
  const json = diagnosticsFilePreview({ path: "errors.json", content: lines }, 30);
  assert.equal(json.clipped, "head");
  assert.ok(json.text.startsWith("line 00"), json.text);
  assert.ok(json.text.endsWith("\n"), "ends on a full line");
  assert.equal(diagnosticsFilePreview({ path: "logs/index.json", content: lines }, 30).clipped, "head");
});
