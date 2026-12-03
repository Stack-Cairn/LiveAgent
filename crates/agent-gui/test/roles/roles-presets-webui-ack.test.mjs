// The roles page in the WebUI connected through the desktop. Should the page hear "saved"
// before the desktop's K-brain write is refused (the refusal arriving as an acknowledgement
// error in a later snapshot: status "error", the table read back), it must not keep saying the
// presets were added, and it must show the refusal.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const iconProxy = () =>
  new Proxy({}, { get: (_target, name) => (name === "__esModule" ? false : () => null) });

test("a preset add the desktop refuses after the Gateway took it is not reported as added", async () => {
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
    assert.equal(settings.roles.length, 7);

    // The Gateway took the update.
    await act(() => saveStatus.publishSettingsSaveState({ status: "saved" }));
    // The desktop's acknowledgement: K-brain refused, the table is read back.
    await act(() => {
      settings = settingsModule.normalizeSettings({ ...settings, roles: [mine] });
      root.render(element());
      saveStatus.publishSettingsSaveState({
        status: "error",
        message: "at most 128 roles are allowed",
      });
    });

    assert.equal(host.querySelectorAll("[data-role-card]").length, 1, "K-brain's table");
    assert.doesNotMatch(host.textContent, /已添加/, "the page does not say the presets were added");
    assert.ok(host.querySelector("[data-roles-notice='error']"), "the refusal is shown");
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
  }
});
