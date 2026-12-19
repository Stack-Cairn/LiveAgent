// The iOS app (crates/agent-mobile) can only be pointed at another Gateway from
// its own form, so inside it the WebUI must offer a way back to it. The Android
// app runs everything itself and signs the page in: it has neither to change.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { renderToStaticMarkup } from "react-dom/server";
import * as jsxRuntime from "react/jsx-runtime";

import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const icon = () => null;
const loader = createWebModuleLoader({
  rootDir,
  mocks: {
    "react/jsx-runtime": jsxRuntime,
    // Menus render into a portal only while open; show the content in place.
    "@liveagent/ui/components/ui/dropdown-menu": new Proxy(
      {},
      { get: () => (props) => jsxRuntime.jsx("div", { children: props.children }) },
    ),
    "@liveagent/ui/components/IconSet": new Proxy({}, { get: () => icon }),
  },
});
const { isMobileShell, isStandaloneApp, requestGatewayChange } = loader.loadModule("src/lib/mobileShell.ts");
const { UserMenu } = loader.loadModule("src/app/UserMenu.tsx");
const { LoginPage } = loader.loadModule("src/pages/LoginPage.tsx");
const { WEBUI_TRANSLATION_OVERRIDES } = loader.loadModule("src/i18n/config.ts");

function withGlobal(name, value, run) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, name);
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true });
  try {
    return run();
  } finally {
    if (previous) Object.defineProperty(globalThis, name, previous);
    else delete globalThis[name];
  }
}

const BROWSER = { userAgent: "Mozilla/5.0 (Linux; Android 16) Chrome/143.0 Mobile Safari/537.36" };
const APP = { userAgent: `${BROWSER.userAgent} LiveAgentMobile/1.3.0` };

const STANDALONE = { userAgent: `${BROWSER.userAgent} LiveAgentStandalone/1.3.0` };

function renderUserMenu() {
  return renderToStaticMarkup(
    jsxRuntime.jsx(UserMenu, {
      open: true,
      onOpenChange() {},
      userMenuLabel: "kbrain",
      userAvatarLabel: "K",
      agentStatus: "online",
      agentSelector: "agents",
      onLogout() {},
      theme: "light",
      onToggleTheme() {},
      onOpenSettings() {},
    }),
  );
}

function renderLogin() {
  return renderToStaticMarkup(
    jsxRuntime.jsx(LoginPage, {
      token: "",
      error: null,
      isSubmitting: false,
      onTokenChange() {},
      onSubmit() {},
    }),
  );
}

test("only the native apps are detected as the mobile shell", () => {
  assert.equal(withGlobal("navigator", BROWSER, isMobileShell), false);
  assert.equal(withGlobal("navigator", APP, isMobileShell), true);
  assert.equal(withGlobal("navigator", STANDALONE, isMobileShell), false);
  assert.equal(withGlobal("navigator", STANDALONE, isStandaloneApp), true);
  assert.equal(withGlobal("navigator", APP, isStandaloneApp), false);
});

test("the account menu offers only what the app can do", () => {
  const logout = /退出|Log ?out|Sign ?out/i;
  const change = /更换网关|Change Gateway/;
  const [browser, app, standalone] = [BROWSER, APP, STANDALONE].map((agent) =>
    withGlobal("navigator", agent, renderUserMenu),
  );
  assert.match(browser, logout);
  assert.doesNotMatch(browser, change);
  assert.match(app, logout);
  assert.match(app, change);
  assert.doesNotMatch(standalone, logout);
  assert.doesNotMatch(standalone, change);
  assert.match(standalone, /agents/);
  // Its header has no room for these two.
  const settings = /设置|Settings/;
  assert.match(standalone, settings);
  assert.doesNotMatch(browser, settings);
});

test("the login page offers to change the Gateway only inside the apps", () => {
  const label = /更换网关|Change Gateway/;
  assert.doesNotMatch(withGlobal("navigator", BROWSER, renderLogin), label);
  assert.match(withGlobal("navigator", APP, renderLogin), label);
  for (const locale of ["en-US", "zh-CN"]) {
    assert.ok(WEBUI_TRANSLATION_OVERRIDES[locale]["gatewayWeb.mobile.changeGateway"], locale);
  }
});

test("changing the Gateway navigates to the URL both apps intercept", () => {
  const visited = [];
  const window = { location: { assign: (url) => visited.push(url) } };
  withGlobal("window", window, requestGatewayChange);
  assert.deepEqual(visited, ["liveagent://change-gateway"]);
});
