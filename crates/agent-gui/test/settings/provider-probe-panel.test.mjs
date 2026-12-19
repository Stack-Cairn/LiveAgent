// "Test connection" in the provider editor: the button runs the probe on the
// current draft, the strip under the model list toolbar lists the five steps
// with status and duration, the failed step's error, the endpoint / address
// class / proxy route line and the hints. Covered here with the real hook and
// components against a fake host adapter: unsupported backend (button disabled
// with the reason shown), a support check that failed (button stays usable and
// a click checks again), running, done, request failed, dismissal, results
// dropped when the draft changes or the editor closes, and the result being
// remembered for the diagnostics bundle.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

// Icons are irrelevant here; the default ~icons mock yields plain objects react-dom cannot render.
const iconSetMock = new Proxy({}, { get: () => () => null });

let availability = async () => true;
let availabilityChecks = 0;
const probeCalls = [];
let pending = [];

const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": iconSetMock,
    [fileURLToPath(new URL("../../../agent-ui/src/components/IconSet.tsx", import.meta.url))]:
      iconSetMock,
    "@liveagent/adapters/providerSettings": {
      providerProbeAvailable: () => {
        availabilityChecks += 1;
        return availability();
      },
      probeProvider: (input) => {
        probeCalls.push(input);
        return new Promise((resolve, reject) => pending.push({ resolve, reject }));
      },
    },
  },
});
const { useProviderProbe } = env.loadModule("@liveagent/ui/pages/settings/useProviderProbe.ts");
const { ProviderProbeButton, ProviderProbePanel } = env.loadModule(
  "@liveagent/ui/pages/settings/ProviderProbePanel.tsx",
);
const { clearProbeResults, recentProbeResults } = env.loadModule(
  "@liveagent/ui/lib/diagnostics/probeResults.ts",
);
const { SETTINGS_EN_US } = env.loadModule("@liveagent/ui/i18n/namespaces/settingsEnUS.ts");
const t = (key) => SETTINGS_EN_US[key] ?? key;

const DRAFT = {
  providerId: "relay-1",
  type: "codex",
  requestFormat: "openai-responses",
  baseUrl: "https://192.168.1.20:8443/v1",
  apiKey: "",
  useSystemProxy: true,
  isFullUrl: false,
  modelsUrl: "",
  customHeaders: [],
  model: "model-a",
};

const LAN_TLS_FAILURE = {
  providerId: "relay-1",
  endpoint: "https://192.168.1.20:8443",
  addressClass: "private",
  proxy: { mode: "managed", route: "proxy", useSystemProxy: true },
  steps: [
    { name: "dns", ok: true, skipped: false, durationMs: 3, detail: "via proxy" },
    { name: "connect", ok: true, skipped: false, durationMs: 12 },
    {
      name: "tls",
      ok: false,
      skipped: false,
      durationMs: 1420,
      error: `x509: certificate signed by unknown authority ${"detail-".repeat(40)}`,
      errorCode: "unreachable",
    },
    { name: "models", ok: false, skipped: true },
    { name: "chat", ok: false, skipped: true },
  ],
  ok: false,
};

const ALL_OK = {
  providerId: "relay-1",
  endpoint: "https://api.example.com",
  addressClass: "public",
  proxy: { mode: "managed", route: "direct", useSystemProxy: false },
  tls: { version: "TLS 1.3" },
  steps: [
    { name: "dns", ok: true, skipped: false, durationMs: 3, detail: "2 addresses" },
    { name: "connect", ok: true, skipped: false, durationMs: 12 },
    { name: "tls", ok: true, skipped: false, durationMs: 40 },
    { name: "models", ok: true, skipped: false, durationMs: 180, status: 200 },
    { name: "chat", ok: true, skipped: false, durationMs: 950, status: 200 },
  ],
  ok: true,
};

function Harness({ input }) {
  const probe = useProviderProbe(input);
  return env.React.createElement(
    "div",
    null,
    env.React.createElement(ProviderProbeButton, { probe, t }),
    env.React.createElement(ProviderProbePanel, { probe, t }),
  );
}

async function open(input = DRAFT) {
  probeCalls.length = 0;
  availabilityChecks = 0;
  pending = [];
  clearProbeResults();
  const container = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(container);
  const render = (next) =>
    env.act(async () => root.render(env.React.createElement(Harness, { input: next })));
  await render(input);
  // Let the capability read settle.
  await env.act(async () => {});
  const button = () =>
    [...container.querySelectorAll("button")].find((item) =>
      [t("settings.providerProbe.action"), t("settings.providerProbe.running")].includes(
        item.textContent,
      ),
    );
  return {
    container,
    render,
    button,
    click: () => env.act(async () => button().click()),
    settle: (index, outcome) =>
      env.act(async () => {
        if (outcome instanceof Error) pending[index].reject(outcome);
        else pending[index].resolve(outcome);
      }),
    close: async () => {
      await env.act(async () => root.unmount());
      container.remove();
    },
  };
}

test.after(() => env.cleanup());

test("a backend without the capability shows the button disabled with the reason", async () => {
  availability = async () => false;
  const view = await open();
  try {
    assert.equal(view.button().disabled, true, "the button stays visible");
    assert.ok(view.container.textContent.includes(t("settings.providerProbe.unsupported")));
    await view.click();
    assert.equal(probeCalls.length, 0);
    assert.equal(availabilityChecks, 1, "a positive 'no' is not asked again");
  } finally {
    availability = async () => true;
    await view.close();
  }
});

const unknownLine = (view) => view.container.querySelector("[data-probe-availability='unknown']");
const unsupportedLine = (view) =>
  view.container.querySelector("[data-probe-availability='unsupported']");

test("a support check that failed is not reported as unsupported; a click checks again", async () => {
  availability = async () => {
    throw new Error("K-brain backend connection is not ready");
  };
  const view = await open();
  try {
    assert.equal(view.button().disabled, false, "the button stays usable");
    assert.equal(unsupportedLine(view), null, "no 'update K-brain' for a failed check");
    assert.equal(
      unknownLine(view).textContent,
      t("settings.providerProbe.availabilityUnknown"),
    );
    assert.equal(availabilityChecks, 1);

    // Still failing: the click reports the failure and stays retryable.
    await view.click();
    assert.equal(availabilityChecks, 2);
    assert.equal(probeCalls.length, 0, "no probe before support is known");
    assert.ok(
      view.container.textContent.includes(
        "The test request did not complete: K-brain backend connection is not ready",
      ),
    );
    assert.equal(view.button().disabled, false);
    assert.ok(unknownLine(view));

    // The backend is up now: the click checks, then probes.
    availability = async () => true;
    await view.click();
    assert.equal(availabilityChecks, 3);
    assert.equal(probeCalls.length, 1);
    assert.equal(unknownLine(view), null);
    await view.settle(0, ALL_OK);
    assert.ok(view.container.querySelector("[data-provider-probe='ok']"));

    // Known to be supported: later clicks probe directly.
    await view.click();
    assert.equal(availabilityChecks, 3);
    assert.equal(probeCalls.length, 2);
  } finally {
    availability = async () => true;
    await view.close();
  }
});

test("a re-check on click that answers 'no' turns into the unsupported strip", async () => {
  availability = async () => {
    throw new Error("timeout");
  };
  const view = await open();
  try {
    availability = async () => false;
    await view.click();
    assert.equal(probeCalls.length, 0);
    assert.equal(view.button().disabled, true);
    assert.equal(unsupportedLine(view).textContent, t("settings.providerProbe.unsupported"));
    assert.equal(unknownLine(view), null);
    assert.ok(!view.container.textContent.includes("The test request did not complete"));
  } finally {
    availability = async () => true;
    await view.close();
  }
});

test("a probe refused as unsupported flips to the unsupported strip, not a request failure", async () => {
  const view = await open();
  try {
    await view.click();
    await view.settle(
      0,
      Object.assign(new Error("K-brain backend does not support the provider probe"), {
        code: "provider_probe_unsupported",
      }),
    );
    assert.equal(unsupportedLine(view).textContent, t("settings.providerProbe.unsupported"));
    assert.equal(view.button().disabled, true);
    assert.ok(!view.container.textContent.includes("The test request did not complete"));
    assert.equal(recentProbeResults().length, 0);
  } finally {
    await view.close();
  }
});

test("reopening the editor checks support again", async () => {
  availability = async () => {
    throw new Error("still starting");
  };
  const first = await open();
  assert.ok(unknownLine(first));
  await first.close();

  availability = async () => true;
  const second = await open();
  try {
    assert.equal(availabilityChecks, 1, "a fresh check for the new editor");
    assert.equal(unknownLine(second), null);
    assert.equal(second.button().disabled, false);
  } finally {
    await second.close();
  }
});

test("a probe runs on the draft and lists the five steps, the route line and the hints", async () => {
  const view = await open();
  try {
    assert.equal(view.button().disabled, false);
    assert.equal(view.container.querySelector("[data-provider-probe]"), null, "idle: no result");

    await view.click();
    assert.deepEqual(probeCalls, [DRAFT], "the draft is sent as it stands");
    assert.equal(view.button().disabled, true, "no second probe while one runs");
    assert.equal(view.button().getAttribute("aria-busy"), "true");
    assert.equal(view.button().textContent, t("settings.providerProbe.running"));
    assert.ok(view.container.textContent.includes(t("settings.providerProbe.runningHint")));

    await view.settle(0, LAN_TLS_FAILURE);
    assert.equal(view.button().disabled, false);
    const panel = view.container.querySelector("[data-provider-probe]");
    assert.equal(panel.getAttribute("data-provider-probe"), "failed");
    assert.ok(panel.textContent.includes("Connection test failed at: TLS handshake"));

    const rows = [...panel.querySelectorAll("[data-probe-step]")];
    assert.deepEqual(
      rows.map((row) => [
        row.getAttribute("data-probe-step"),
        row.getAttribute("data-probe-status"),
      ]),
      [
        ["dns", "ok"],
        ["connect", "ok"],
        ["tls", "failed"],
        ["models", "skipped"],
        ["chat", "skipped"],
      ],
    );
    assert.ok(rows[0].textContent.includes("DNS lookup"));
    assert.ok(rows[0].textContent.includes("3 ms"));
    assert.ok(rows[0].textContent.includes("via proxy"));
    assert.ok(rows[2].textContent.includes("Failed"));
    assert.ok(rows[2].textContent.includes("1.4 s"));
    assert.ok(
      rows[2].textContent.includes(LAN_TLS_FAILURE.steps[2].error),
      "the failed step shows its whole error text",
    );
    assert.ok(rows[3].textContent.includes("Skipped"));
    assert.ok(!rows[0].textContent.includes(LAN_TLS_FAILURE.steps[2].error));

    assert.equal(
      panel.querySelector("[data-probe-route]").textContent,
      "https://192.168.1.20:8443 · LAN address · Via app proxy",
    );
    assert.ok(panel.textContent.includes("Model used for the chat step: model-a"));
    assert.deepEqual(
      [...panel.querySelectorAll("[data-probe-hint]")].map((hint) =>
        hint.getAttribute("data-probe-hint"),
      ),
      ["lanViaProxy", "untrustedCertificate"],
    );
    assert.ok(panel.textContent.includes(t("settings.providerProbe.hint.lanViaProxy")));
    assert.ok(panel.textContent.includes(t("settings.providerProbe.hint.untrustedCertificate")));

    // Long text wraps: nothing in the strip is cut with an ellipsis.
    for (const node of [panel, ...panel.querySelectorAll("*")]) {
      assert.ok(!/\btruncate\b|\bline-clamp-/.test(node.getAttribute("class") ?? ""));
    }
    // The strip scrolls inside the tile and is capped lower in the one-column layout.
    assert.match(panel.getAttribute("class"), /\bmax-h-64\b/);
    assert.match(panel.getAttribute("class"), /max-\[640px\]:max-h-40/);
    assert.ok(
      view.container.querySelector(`button[aria-label="${t("settings.providerProbe.dismiss")}"]`),
      "the result can be dismissed",
    );

    const remembered = recentProbeResults();
    assert.equal(remembered.length, 1);
    assert.equal(remembered[0].providerId, "relay-1");
    assert.deepEqual(remembered[0].result, LAN_TLS_FAILURE);
  } finally {
    await view.close();
  }
});

test("a passing probe reads as OK, shows HTTP statuses and no hint; dismissing hides it", async () => {
  const view = await open({ ...DRAFT, providerId: undefined, model: undefined });
  try {
    await view.click();
    await view.settle(0, ALL_OK);
    const panel = view.container.querySelector("[data-provider-probe]");
    assert.equal(panel.getAttribute("data-provider-probe"), "ok");
    assert.ok(panel.textContent.includes(t("settings.providerProbe.resultOk")));
    assert.equal(
      panel.querySelector("[data-probe-route]").textContent,
      "https://api.example.com · Public address · Direct",
    );
    assert.equal(panel.querySelectorAll("[data-probe-hint]").length, 0);
    assert.ok(!panel.textContent.includes("Model used for the chat step"), "no model was sent");
    const rows = [...panel.querySelectorAll("[data-probe-step]")];
    assert.ok(rows.every((row) => row.getAttribute("data-probe-status") === "ok"));
    assert.ok(rows[2].textContent.includes("TLS 1.3"));
    assert.ok(rows[3].textContent.includes("HTTP 200"));
    assert.ok(rows[4].textContent.includes("950 ms"));
    assert.equal(recentProbeResults()[0].providerId, "draft", "an unsaved provider is the draft");

    const dismiss = view.container.querySelector(
      `button[aria-label="${t("settings.providerProbe.dismiss")}"]`,
    );
    await env.act(async () => dismiss.click());
    assert.equal(view.container.querySelector("[data-provider-probe]"), null);
    assert.equal(view.button().disabled, false, "the test can be run again");
  } finally {
    await view.close();
  }
});

test("a request that does not complete shows its message and can be retried", async () => {
  const view = await open();
  try {
    await view.click();
    await view.settle(0, new Error("K-brain backend connection is not ready $& {error}"));
    assert.equal(view.container.querySelector("[data-provider-probe]"), null);
    assert.ok(
      view.container.textContent.includes(
        "The test request did not complete: K-brain backend connection is not ready $& {error}",
      ),
      "the message is inserted literally",
    );
    assert.equal(recentProbeResults().length, 0, "only completed probes are remembered");

    await view.click();
    assert.equal(probeCalls.length, 2);
    await view.settle(1, ALL_OK);
    assert.ok(view.container.querySelector("[data-provider-probe='ok']"));
    assert.ok(!view.container.textContent.includes("The test request did not complete"));
  } finally {
    await view.close();
  }
});

test("editing the draft drops a shown result and ignores the answer still in flight", async () => {
  const view = await open();
  try {
    await view.click();
    await view.settle(0, LAN_TLS_FAILURE);
    assert.ok(view.container.querySelector("[data-provider-probe]"));

    // Only the model for the chat step changed: the result still describes this draft.
    await view.render({ ...DRAFT, model: "model-b" });
    assert.ok(view.container.querySelector("[data-provider-probe]"));

    await view.render({ ...DRAFT, useSystemProxy: false });
    assert.equal(view.container.querySelector("[data-provider-probe]"), null);

    await view.click();
    assert.equal(probeCalls.at(-1).useSystemProxy, false);
    assert.equal(view.button().disabled, true);
    await view.render({ ...DRAFT, useSystemProxy: false, baseUrl: "https://other.example/v1" });
    assert.equal(view.button().disabled, false, "the running state belongs to the old draft");
    await view.settle(1, ALL_OK);
    assert.equal(view.container.querySelector("[data-provider-probe]"), null, "stale answer");
    assert.equal(recentProbeResults().length, 1, "still kept for the diagnostics bundle");
  } finally {
    await view.close();
  }
});

test("closing the editor while a probe runs ignores its answer", async () => {
  const view = await open();
  await view.click();
  await view.close();
  await env.act(async () => pending[0].resolve(ALL_OK));
  assert.deepEqual(
    recentProbeResults().map((entry) => entry.providerId),
    ["relay-1"],
    "the finished probe is still remembered",
  );
});
