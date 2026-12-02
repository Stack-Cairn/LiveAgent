// The roles page heard "saved" and said the presets were added; the backend's refusal arrives
// afterwards (a WebUI hearing it in a later snapshot). The page takes the success notice back,
// shows the refusal and the backend's table.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const iconProxy = () =>
  new Proxy({}, { get: (_target, name) => (name === "__esModule" ? false : () => null) });

test("a refusal after the save was reported takes the presets-added notice back", async () => {
  const ref = {};
  const h = (...args) => ref.React.createElement(...args);
  const env = await createDomTestEnv({
    mocks: {
      "../../components/IconSet": iconProxy(),
      "../../components/ui/dropdown-menu": {
        DropdownMenu: ({ children }) => h("div", null, children),
        DropdownMenuTrigger: ({ children, render: _render, ...rest }) =>
          h("button", { type: "button", ...rest }, children),
        DropdownMenuContent: ({ children }) => h("div", null, children),
        DropdownMenuItem: ({ children, onSelect, className: _c, ...rest }) =>
          h("button", { type: "button", onClick: () => onSelect?.(), ...rest }, children),
        DropdownMenuSeparator: () => h("hr"),
      },
      "../settings/RoleModal": { RoleModal: () => null },
      "../../components/ui/confirm-dialog": {
        useConfirmDialog: () => ({ confirm: async () => true, dialog: null }),
      },
    },
  });
  ref.React = env.React;
  const { RolesPage } = env.loadModule("@liveagent/ui/pages/roles/RolesPage.tsx");
  const saveStatus = env.loadModule("@liveagent/ui/lib/settings/settingsSaveStatus.ts");
  const settingsModule = env.loadModule("src/lib/settings/index.ts");
  const mine = { id: "mine", name: "Mine", description: "", prompt: "", enabled: true };
  let settings = settingsModule.normalizeSettings({ rolesRevision: 4, roles: [mine] });
  const host = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(host);
  const element = () =>
    env.React.createElement(RolesPage, {
      settings,
      setSettings: (updater) => {
        const next = updater(settings);
        if (next === settings) return;
        settings = next;
        saveStatus.publishSettingsSaveState({ status: "saving" });
        root.render(element());
      },
    });
  const act = (fn) => env.act(async () => fn());
  try {
    saveStatus.publishSettingsSaveState({ status: "saved" });
    await act(() => root.render(element()));
    await act(() => host.querySelector("[data-roles-page-action='presets']").click());
    await act(() => saveStatus.publishSettingsSaveState({ status: "saved" }));
    assert.ok(host.querySelector("[data-roles-notice='info']"), "the presets were reported added");

    await act(() => {
      settings = settingsModule.normalizeSettings({ ...settings, roles: [mine] });
      root.render(element());
      saveStatus.publishSettingsSaveState({
        status: "error",
        message: "at most 128 roles are allowed",
        roles: true,
      });
    });
    assert.equal(host.querySelector("[data-roles-notice='info']"), null, "the notice is taken back");
    const error = host.querySelector("[data-roles-notice='error']");
    assert.ok(error, "the refusal is shown");
    assert.match(error.textContent, /at most 128 roles/);
    assert.equal(host.querySelectorAll("[data-role-card]").length, 1, "K-brain's table");
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
  }
});
