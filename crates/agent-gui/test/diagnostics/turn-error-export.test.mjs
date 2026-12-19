// The error row of a failed turn offers the diagnostics export for every kind
// of failure, in both locales, next to Retry and the provider settings link.
//
// Assertions compare strings, never DOM nodes.
import assert from "node:assert/strict";
import { test } from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

let locale = "en-US";
let sharedMessage = () => undefined;
const t = (key) => sharedMessage(key, locale) ?? key;
const EmptyIcon = () => null;
const env = await createDomTestEnv({
  mocks: {
    "../../i18n/index": { useLocale: () => ({ locale, t }) },
    "../IconSet": new Proxy({}, { get: () => EmptyIcon }),
  },
});
({ sharedMessage } = env.loadModule("@liveagent/ui/i18n/hostTranslations.ts"));
const { React, act, createRoot } = env;
const { TurnErrorNotice, TurnErrorSettingsProvider } = env.loadModule(
  "@liveagent/ui/components/chat/TurnErrorNotice.tsx",
);
const { subscribeDiagnosticsExportRequests } = env.loadModule(
  "@liveagent/ui/lib/diagnostics/exportRequests.ts",
);

test.after(() => env.cleanup());

function render(element) {
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  act(() => root.render(element));
  return {
    host,
    unmount: () => {
      act(() => root.unmount());
      host.remove();
    },
  };
}

const ERRORS = [
  ["auth", '401 Unauthorized: {"error":{"message":"Incorrect API key"}}'],
  ["rate_limit", "429 Too Many Requests"],
  ["server", "HTTP 503 Service Unavailable"],
  ["connection", "unexpected EOF"],
  ["unknown", "tool budget exhausted"],
];

test("every kind of failed turn has an export button that opens the diagnostics dialog", () => {
  let requests = 0;
  const unsubscribe = subscribeDiagnosticsExportRequests(() => {
    requests += 1;
  });
  try {
    for (const [lang, label] of [
      ["en-US", "Export diagnostics"],
      ["zh-CN", "导出诊断信息"],
    ]) {
      locale = lang;
      for (const [kind, error] of ERRORS) {
        const before = requests;
        const view = render(React.createElement(TurnErrorNotice, { error }));
        assert.equal(
          view.host.querySelector("[data-turn-error]").getAttribute("data-turn-error"),
          kind,
        );
        const button = view.host.querySelector("[data-turn-error-export]");
        assert.equal(button?.tagName, "BUTTON", `${lang} ${kind}: no export button`);
        assert.equal(button.textContent, label);
        const classes = button.getAttribute("class") ?? "";
        assert.ok(!/\btruncate\b/.test(classes), classes);
        assert.ok(/\bwhitespace-normal\b/.test(classes), "the label may wrap on a narrow transcript");
        act(() => button.click());
        assert.equal(requests, before + 1, `${lang} ${kind}`);
        view.unmount();
      }
    }
  } finally {
    unsubscribe();
  }
});

test("the export button sits in the wrapping action row with Retry and provider settings", () => {
  locale = "en-US";
  let retried = 0;
  let opened = 0;
  const view = render(
    React.createElement(
      TurnErrorSettingsProvider,
      { value: () => (opened += 1) },
      React.createElement(TurnErrorNotice, {
        error: "401 Unauthorized",
        errorDetail: { kind: "invalid_api_key", upstreamStatus: 401 },
        onRetry: () => (retried += 1),
      }),
    ),
  );
  const row = view.host.querySelector("[data-turn-error-export]").parentElement;
  assert.ok(/\bflex-wrap\b/.test(row.getAttribute("class") ?? ""));
  const labels = [...row.querySelectorAll("button")].map((button) => button.textContent);
  assert.deepEqual(labels, ["Retry", "Open provider settings", "Export diagnostics"]);
  act(() => row.querySelector("[data-turn-error-retry]").click());
  assert.equal(retried, 1, "Retry still works");
  view.unmount();
  assert.equal(opened, 0);
});
