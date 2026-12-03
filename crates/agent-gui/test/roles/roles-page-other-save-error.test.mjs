// While a role change from the roles page is saving, another setting's save fails. The host
// marks that failure as carrying no role edit; the page keeps waiting for its own change and
// shows no role failure.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const iconProxy = () =>
  new Proxy({}, { get: (_target, name) => (name === "__esModule" ? false : () => null) });

test("another setting's failed save is not shown as the role change's failure", async () => {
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

    // The theme save made meanwhile fails.
    await act(() =>
      saveStatus.publishSettingsSaveState({ status: "error", message: "disk full", roles: false }),
    );
    assert.equal(host.querySelector("[data-roles-notice='error']"), null, "no role failure shown");

    // The role change's own outcome still settles the page.
    await act(() => saveStatus.publishSettingsSaveState({ status: "saved" }));
    assert.equal(host.querySelector("[data-roles-notice='error']"), null);
    assert.ok(host.querySelector("[data-roles-notice='info']"), "the presets were added");
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
  }
});
