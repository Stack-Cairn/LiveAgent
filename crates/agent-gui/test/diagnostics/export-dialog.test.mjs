// The export dialog previews the redacted bundle before saving: the file list,
// each file's content on demand, and the redaction tally. Host adapter,
// clipboard and dialog chrome are fakes; nothing reaches a real clipboard,
// file system or backend.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const HOME = "/Users/fixture-user";

test("preview lists files and redactions, copy uses the injected clipboard, save goes to the host", async () => {
  let env;
  const Box = ({ children, ...rest }) =>
    env.React.createElement("div", { "data-testid": rest["data-testid"] }, children);
  const icons = new Proxy({}, { get: (_target, name) => (name === "__esModule" ? false : () => null) });
  const saved = [];
  let collectCalls = 0;
  env = await createDomTestEnv({
    mocks: {
      "@liveagent/ui/components/IconSet": icons,
      "@liveagent/ui/components/ui/dialog": Object.fromEntries(
        "Dialog DialogBody DialogContent DialogDescription DialogFooter DialogHeader DialogTitle"
          .split(" ")
          .map((name) => [name, Box]),
      ),
      "@liveagent/ui/i18n/index": { useLocale: () => ({ locale: "en", t: (key) => key }) },
      "@liveagent/adapters/diagnostics": {
        DIAGNOSTICS_SAVE_LABEL_KEY: "diagnostics.save",
        collectHostDiagnostics: async () => {
          collectCalls += 1;
          return {
            host: "desktop",
            app: { version: "1.0.0", os: "macos", arch: "aarch64" },
            kbrain: { health: null, healthError: "offline", connection: { state: "unreachable" } },
            sessionCount: 0,
            logFiles: [
              {
                name: "k-brain.log",
                content: `start ${HOME}/x api_key=sk-fixture-provider-key-0123456789\n`,
                truncated: false,
                originalBytes: 60,
              },
            ],
            homeDirs: [HOME],
            proxy: { state: "enabled", kind: "http", target: "proxy.local:8080", authConfigured: true },
          };
        },
        saveDiagnosticsBundle: async (bundle) => {
          saved.push(bundle);
          return { status: "saved", location: "~/Downloads/x.zip" };
        },
      },
    },
  });
  const { React, act, createRoot } = env;
  const { normalizeSettings } = env.loadModule("@liveagent/ui/lib/settings/index.ts");
  const { DiagnosticsExportDialog } = env.loadModule(
    "@liveagent/ui/components/diagnostics/DiagnosticsExportDialog.tsx",
  );
  // A remembered "test connection" result; the dialog passes it to the bundle.
  const { rememberProbeResult, clearProbeResults } = env.loadModule(
    "@liveagent/ui/lib/diagnostics/probeResults.ts",
  );
  rememberProbeResult("fake/provider", {
    providerId: "fake/provider",
    endpoint: "https://llm.example.test",
    addressClass: "public",
    proxy: { mode: "managed", route: "proxy", useSystemProxy: true },
    steps: [{ name: "dns", ok: false, skipped: false, error: "no such host", errorCode: "unreachable" }],
    ok: false,
  });
  const writes = [];
  const clipboard = { writeText: async (text) => void writes.push(text) };
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () =>
      root.render(
        React.createElement(DiagnosticsExportDialog, {
          open: true,
          onOpenChange: () => {},
          settings: normalizeSettings({}),
          clipboard,
          now: undefined,
        }),
      ),
    );
    await act(() => new Promise((resolve) => setTimeout(resolve, 0)));
    assert.equal(collectCalls, 1);
    const files = [...host.querySelectorAll("[data-testid=diagnostics-file-list] li")].map(
      (item) => item.textContent,
    );
    assert.ok(files.some((text) => text.includes("summary.txt")));
    assert.ok(files.some((text) => text.includes("logs/k-brain.log")));
    const redactions = host.querySelector("[data-testid=diagnostics-redactions]").textContent;
    assert.match(redactions, /diagnostics\.redaction\.homePath/);
    assert.match(redactions, /diagnostics\.redaction\.secretAssignment/);

    // Every row is a button; the content is rendered only while it is open.
    assert.ok(files.some((text) => text.includes("providers/fake_provider-probe.json")), files.join("\n"));
    const toggles = [...host.querySelectorAll("[data-testid=diagnostics-file-toggle]")];
    assert.equal(toggles.length, files.length);
    assert.ok(toggles.every((toggle) => toggle.tagName === "BUTTON" && toggle.getAttribute("type") === "button"));
    assert.ok(toggles.every((toggle) => toggle.getAttribute("aria-expanded") === "false"));
    assert.equal(host.querySelectorAll("[data-testid=diagnostics-file-content]").length, 0);
    const toggleOf = (path) => toggles.find((toggle) => toggle.getAttribute("data-file-path") === path);
    const contentOf = (path) => {
      const id = toggleOf(path).getAttribute("aria-controls");
      return id ? host.querySelector(`[id="${id}"]`) : null;
    };

    await act(async () => toggleOf("logs/k-brain.log").click());
    assert.equal(toggleOf("logs/k-brain.log").getAttribute("aria-expanded"), "true");
    assert.equal(host.querySelectorAll("[data-testid=diagnostics-file-content]").length, 1);
    const shownLog = contentOf("logs/k-brain.log").textContent;
    assert.match(shownLog, /start ~\/x/);
    assert.ok(!shownLog.includes("sk-fixture-provider-key"), shownLog);
    assert.ok(!shownLog.includes("fixture-user"), shownLog);

    // Several files can be open at once, and what is shown is what gets saved.
    await act(async () => toggleOf("settings.json").click());
    await act(async () => toggleOf("providers/fake_provider-probe.json").click());
    assert.equal(host.querySelectorAll("[data-testid=diagnostics-file-content]").length, 3);
    assert.match(contentOf("settings.json").textContent, /"target": "proxy\.local:8080"/);
    assert.match(contentOf("providers/fake_provider-probe.json").textContent, /no such host/);
    assert.equal(host.querySelectorAll("[data-testid=diagnostics-file-clipped]").length, 0);

    await act(async () => toggleOf("logs/k-brain.log").click());
    assert.equal(toggleOf("logs/k-brain.log").getAttribute("aria-expanded"), "false");
    assert.equal(toggleOf("logs/k-brain.log").getAttribute("aria-controls"), null);
    assert.equal(host.querySelectorAll("[data-testid=diagnostics-file-content]").length, 2);

    await act(async () => host.querySelector("[data-testid=diagnostics-copy-summary]").click());
    assert.equal(writes.length, 1);
    assert.match(writes[0], /LiveAgent diagnostics summary/);
    assert.match(writes[0], /App proxy: enabled http proxy\.local:8080 \(auth configured\)/);
    assert.match(writes[0], /fake\/provider @ .*: failed at dns - no such host/);
    assert.ok(!writes[0].includes("fixture-user"));
    assert.match(host.textContent, /diagnostics\.summaryCopied/);

    await act(async () => host.querySelector("[data-testid=diagnostics-save]").click());
    assert.equal(saved.length, 1);
    const log = saved[0].files.find((file) => file.path === "logs/k-brain.log").content;
    assert.ok(!log.includes("sk-fixture-provider-key"), log);
    assert.ok(!log.includes("fixture-user"), log);
    assert.match(host.textContent, /~\/Downloads\/x\.zip/);
    assert.equal(
      saved[0].files.find((file) => file.path === "settings.json").content,
      contentOf("settings.json").textContent,
      "the expanded view shows the file exactly as saved",
    );
  } finally {
    await act(async () => root.unmount());
    host.remove();
    clearProbeResults();
    env.cleanup();
  }
});
