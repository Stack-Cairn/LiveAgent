// Role edits through the desktop: the Gateway takes the update, the desktop writes K-brain
// afterwards and reports the outcome in its ack. The save state waits for that ack, says
// "unconfirmed" when none comes in time, and marks whether a failure carried a role edit.
// Harness mirrors gateway-settings-echo-first-ack.test.mjs: real hook, mocked transport.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";
import React, { act } from "react";
import * as jsxRuntime from "react/jsx-runtime";
import { createRoot } from "react-dom/client";

import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const base = createWebModuleLoader({ rootDir });
const settingsModule = base.loadModule("src/lib/settings");
const syncModule = base.loadModule("@liveagent/ui/lib/settings/sync.ts");

const mine = { id: "mine", name: "Mine", description: "", prompt: "", enabled: true };
const initial = settingsModule.normalizeSettings({ rolesRevision: 4, roles: [mine] });

function snapshot(settings, acks) {
  const payload = structuredClone(syncModule.buildGatewaySettingsSyncPayload(settings));
  if (acks !== undefined) payload.appliedClientSeqs = acks;
  return payload;
}

async function harness(t) {
  const dom = new JSDOM("<!doctype html><html><body></body></html>");
  const cleanups = [];
  t.after(async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
  });
  for (const key of ["window", "document", "navigator", "HTMLElement", "Element", "Node"]) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value: dom.window[key] });
    cleanups.push(() =>
      original ? Object.defineProperty(globalThis, key, original) : delete globalThis[key],
    );
  }
  const originalAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  cleanups.push(() => {
    globalThis.IS_REACT_ACT_ENVIRONMENT = originalAct;
  });

  const updates = [];
  let settingsListener = null;
  const api = {
    subscribeSettings(listener) {
      settingsListener = listener;
      return () => {
        settingsListener = null;
      };
    },
    subscribeConnection() {
      return () => undefined;
    },
    // The desktop reports acks, so this tab marks its updates.
    async getSettings() {
      return snapshot(initial, {});
    },
    async updateSettings(payload) {
      updates.push(structuredClone(payload));
    },
  };
  const loader = createWebModuleLoader({
    rootDir,
    mocks: {
      react: React,
      "react/jsx-runtime": jsxRuntime,
      "@liveagent/ui/lib/automation/index": {
        initAutomation: async () => undefined,
        feedCronSnapshot() {},
        feedHooksSnapshot() {},
      },
      "@liveagent/ui/lib/models/useThinkingLive": { useCatalogLiveVersion: () => 0 },
      "@liveagent/ui/lib/monacoNls": { setPreferredMonacoNlsLocale() {} },
      "@liveagent/ui/lib/shared/fontFamily": {
        ...base.loadModule("@liveagent/ui/lib/shared/fontFamily.ts"),
        applyFontFamilies() {},
      },
      "@/lib/storage": { loadToken: () => "token" },
      "@/lib/stt/webSttSettingsService": {
        webSttSettingsService: {
          get: async () => {
            throw new Error("stt unavailable in test");
          },
        },
      },
      "@/lib/webSettings": {
        loadWebSettings: () => structuredClone(initial),
        persistWebSettings() {},
      },
    },
  });
  const hookModule = loader.loadModule("src/app/hooks/useGatewaySettingsSync.ts");
  const state = { current: null };
  function Probe() {
    state.current = hookModule.useGatewaySettingsSync({
      token: "token",
      api,
      activeAgentId: "agent-a",
    });
    return null;
  }
  const container = document.createElement("div");
  const root = createRoot(container);
  cleanups.push(async () => {
    await act(async () => root.unmount());
    dom.window.close();
  });
  await act(async () => root.render(React.createElement(Probe)));
  const flush = async () => {
    for (let i = 0; i < 5; i += 1) {
      await act(async () => {
        await Promise.resolve();
      });
    }
  };
  await flush();
  return {
    updates,
    get status() {
      return state.current.settingsSaveState;
    },
    get settings() {
      return state.current.settings;
    },
    async update(updater) {
      await act(async () => state.current.setSettings(updater));
      await flush();
    },
    async push(payload) {
      await act(async () => settingsListener(structuredClone(payload)));
      await flush();
    },
    async tick(ms) {
      await act(async () => t.mock.timers.tick(ms));
      await flush();
    },
    clientId() {
      return updates.find((update) => update.syncClient)?.syncClient.id;
    },
    timeout: hookModule.SETTINGS_ECHO_ACK_TIMEOUT_MS,
  };
}

const withRole = (settings) =>
  settingsModule.normalizeSettings({
    ...settings,
    roles: [...settings.roles, { ...mine, id: "added", name: "Added" }],
  });

test("a role edit through the desktop is saved only when the desktop acknowledges it", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = await harness(t);
  assert.equal(h.settings.rolesRevision, 4, "the live settings keep the snapshot's roles");
  await h.update(withRole);
  const id = h.clientId();
  assert.ok(h.updates[0].roles, "the update carries the roles");
  assert.equal(h.status.status, "saving", "the Gateway taking it is not the save");

  const written = settingsModule.normalizeSettings({ ...withRole(initial), rolesRevision: 5 });
  await h.push(snapshot(written, { [id]: { seq: 1 } }));
  assert.equal(h.status.status, "saved");
  assert.equal(h.settings.rolesRevision, 5);
});

test("a refusal in the desktop's ack is a role failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = await harness(t);
  await h.update(withRole);
  const id = h.clientId();
  await h.push(snapshot(initial, { [id]: { seq: 1, error: "at most 128 roles are allowed" } }));
  assert.deepEqual(h.status, {
    status: "error",
    message: "at most 128 roles are allowed",
    roles: true,
  });
  assert.deepEqual(
    h.settings.roles.map((role) => role.id),
    ["mine"],
    "the table read back",
  );
});

test("without an ack in time the role edit is unconfirmed, and saved once the ack comes", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = await harness(t);
  await h.update(withRole);
  const id = h.clientId();
  await h.tick(h.timeout);
  assert.equal(h.status.status, "unconfirmed");
  const written = settingsModule.normalizeSettings({ ...withRole(initial), rolesRevision: 5 });
  await h.push(snapshot(written, { [id]: { seq: 1 } }));
  assert.equal(h.status.status, "saved");
});

test("a refused update without role edits is not a role failure", async (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const h = await harness(t);
  await h.update((prev) => settingsModule.normalizeSettings({ ...prev, theme: "dark" }));
  const id = h.clientId();
  assert.equal(h.updates[0].roles, undefined);
  assert.equal(h.status.status, "saved", "no role edit waits for the ack");
  await h.push(snapshot(initial, { [id]: { seq: 1, error: "disk full" } }));
  assert.deepEqual(h.status, { status: "error", message: "disk full", roles: false });
});
