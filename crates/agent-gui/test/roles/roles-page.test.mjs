// The roles page: the empty state with its two actions, adding the preset roles (and only the
// missing ones), the card grid, new / edit through the shared form, enable / disable and delete
// through the same edit functions as the settings section (quick changes in a row compose), the
// save outcome the host reports (cards saving, the backend's reason when it refused), the
// page without backend roles, and starting a conversation with a role.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const iconProxy = () =>
  new Proxy({}, { get: (_target, name) => (name === "__esModule" ? false : () => null) });

function menuMock(ref) {
  const h = (...args) => ref.React.createElement(...args);
  return {
    DropdownMenu: ({ children }) => h("div", { "data-menu": "" }, children),
    DropdownMenuTrigger: ({ children, render: _render, ...rest }) =>
      h("button", { type: "button", ...rest }, children),
    DropdownMenuContent: ({ children }) => h("div", { "data-menu-content": "" }, children),
    DropdownMenuItem: ({ children, onSelect, disabled, className: _c, ...rest }) =>
      h("button", { type: "button", disabled, onClick: () => onSelect?.(), ...rest }, children),
    DropdownMenuSeparator: () => h("hr"),
  };
}

const role = (id, extra = {}) => ({
  id,
  name: id,
  description: "",
  prompt: "",
  enabled: true,
  ...extra,
});

async function withPage(initial, task, options = {}) {
  const ref = {};
  const modal = { props: null };
  const confirms = [];
  let confirmAnswer = true;
  const env = await createDomTestEnv({
    mocks: {
      "../../components/IconSet": iconProxy(),
      "../../components/ui/dropdown-menu": menuMock(ref),
      "../settings/RoleModal": {
        RoleModal: (props) => {
          modal.props = props;
          return null;
        },
      },
      "../../components/ui/confirm-dialog": {
        useConfirmDialog: () => ({
          confirm: async (props) => {
            confirms.push(props);
            return confirmAnswer;
          },
          dialog: null,
        }),
      },
    },
  });
  ref.React = env.React;
  const { RolesPage } = env.loadModule("@liveagent/ui/pages/roles/RolesPage.tsx");
  const saveStatus = env.loadModule("@liveagent/ui/lib/settings/settingsSaveStatus.ts");
  const settingsModule = env.loadModule("src/lib/settings/index.ts");
  let settings = settingsModule.normalizeSettings(initial);
  const started = [];
  const host = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(host);
  const element = () =>
    env.React.createElement(RolesPage, {
      settings,
      // Like the hosts: the updater runs at once against the latest settings.
      setSettings: (updater) => {
        const next = updater(settings);
        if (next === settings) return;
        settings = next;
        saveStatus.publishSettingsSaveState({ status: "saving" });
        root.render(element());
      },
      onStartConversationWithRole: options.noStart ? undefined : (id) => started.push(id),
    });
  const render = () => env.act(async () => root.render(element()));
  const act = (fn) => env.act(async () => fn());
  // The host finishes the save: optionally with the table it read back, then the outcome.
  const settle = async (state, table) => {
    await act(() => {
      if (table) settings = settingsModule.normalizeSettings({ ...settings, roles: table });
      root.render(element());
      saveStatus.publishSettingsSaveState(state);
    });
  };
  const button = (pattern, scope = host) =>
    [...scope.querySelectorAll("button")].find((item) => pattern.test(item.textContent));
  try {
    saveStatus.publishSettingsSaveState({ status: "saved" });
    await render();
    await task({
      host,
      modal,
      confirms,
      started,
      act,
      settle,
      button,
      current: () => settings,
      refuseConfirm: () => {
        confirmAnswer = false;
      },
    });
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
  }
}

test("the empty page explains roles and offers a new role and the presets", async () => {
  await withPage({ rolesRevision: 1, roles: [] }, async ({ host, modal, button, act, current }) => {
    const empty = host.querySelector("[data-roles-empty]");
    assert.match(empty.textContent, /还没有职位/);
    assert.match(empty.textContent, /职位给会话定好名字、职责、提示词和权限/);
    assert.ok(button(/添加预置职位/, empty));
    await act(() => button(/新建职位/, empty).click());
    assert.equal(modal.props.initialData, undefined);
    await act(() => modal.props.onSave({ name: "Mine", description: "", prompt: "p" }));
    assert.equal(current().roles.length, 1);
    assert.match(current().roles[0].id, /^role-[A-Za-z0-9_-]+$/);
    assert.equal(current().roles[0].enabled, true);
    assert.ok(host.querySelector("[data-roles-grid] [data-role-card]"), "the card appears");
  });
});

test("adding the presets adds six enabled roles and says so once the save is done", async () => {
  await withPage({ rolesRevision: 1, roles: [] }, async ({ host, button, act, settle, current }) => {
    await act(() => button(/添加预置职位/, host.querySelector("[data-roles-empty]")).click());
    assert.equal(current().roles.length, 6);
    assert.equal(current().roles.filter((item) => item.enabled).length, 6);
    assert.equal(current().roles.filter((item) => item.access === "readonly").length, 2);
    assert.equal(host.querySelectorAll("[data-role-card]").length, 6);
    assert.equal(host.querySelectorAll("[data-role-card][data-role-saving]").length, 6);
    assert.equal(host.querySelector("[data-roles-notice]"), null, "nothing claimed before saving");
    await settle({ status: "saved" });
    const notice = host.querySelector("[data-roles-notice='info']");
    assert.match(notice.textContent, /已添加 6 个预置职位：项目经理、前端工程师/);
    assert.equal(host.querySelectorAll("[data-role-card][data-role-saving]").length, 0);
  });
});

test("the page menu adds only missing presets; a refused save shows the backend's reason", async () => {
  await withPage(
    { rolesRevision: 2, roles: [role("preset-planner"), role("mine")] },
    async ({ host, act, settle, current }) => {
      await act(() => host.querySelector("[data-roles-page-action='presets']").click());
      assert.deepEqual(
        current()
          .roles.map((item) => item.id)
          .slice(0, 3),
        ["preset-planner", "mine", "preset-frontend"],
      );
      assert.equal(current().roles.length, 7);
      // K-brain refused (an ID taken by an entry this version does not show): the host read the
      // table back, so the page shows K-brain's table and the reason, never "added".
      await settle(
        { status: "error", message: 'role "preset-writer" already exists' },
        [role("preset-planner"), role("mine")],
      );
      assert.equal(host.querySelectorAll("[data-role-card]").length, 2);
      const notice = host.querySelector("[data-roles-notice='error']");
      assert.match(notice.getAttribute("role"), /alert/);
      assert.match(notice.textContent, /没有保存成功/);
      assert.match(notice.textContent, /preset-writer" already exists/);
      assert.doesNotMatch(host.textContent, /已添加/);
    },
  );
});

test("presets already in the list add nothing and say so", async () => {
  const ids = ["planner", "frontend", "backend", "reviewer", "researcher", "writer"];
  await withPage(
    { rolesRevision: 2, roles: ids.map((id) => role(`preset-${id}`)) },
    async ({ host, act, current }) => {
      const before = current();
      await act(() => host.querySelector("[data-roles-page-action='presets']").click());
      assert.equal(current(), before);
      assert.match(host.querySelector("[data-roles-notice='info']").textContent, /都已在列表里/);
    },
  );
});

test("cards edit through the shared form; quick switches on two cards both apply", async () => {
  await withPage(
    {
      rolesRevision: 3,
      roles: [role("a"), role("b", { enabled: false }), role("c", { access: "readonly" })],
    },
    async ({ host, modal, act, settle, current }) => {
      assert.equal(host.querySelectorAll("[data-roles-grid] [data-role-card]").length, 3);
      assert.match(host.querySelector("[data-roles-count]").textContent, /3 个职位/);
      await act(() => host.querySelector("[data-role-card='b'] button[aria-label]").click());
      assert.equal(modal.props.initialData.id, "b");
      await act(() => modal.props.onSave({ name: "Bee", description: "d", prompt: "p" }));
      assert.equal(current().roles.find((item) => item.id === "b").name, "Bee");
      assert.equal(current().roles.find((item) => item.id === "b").enabled, false);
      // Two switches before any save returns: both changes stay.
      await act(() => {
        host.querySelector("[data-role-card='a'] [data-role-card-action='toggle']").click();
        host.querySelector("[data-role-card='b'] [data-role-card-action='toggle']").click();
      });
      assert.deepEqual(
        current().roles.map((item) => item.enabled),
        [false, true, true],
      );
      assert.ok(host.querySelector("[data-role-card='a'][data-role-saving]"));
      assert.ok(host.querySelector("[data-role-card='b'][data-role-saving]"));
      assert.equal(host.querySelector("[data-role-card='c'][data-role-saving]"), null);
      await settle({ status: "saved" });
      assert.equal(host.querySelectorAll("[data-role-saving]").length, 0);
      assert.equal(host.querySelector("[data-roles-notice]"), null);
    },
  );
});

test("deleting asks first with the settings' wording, then removes the card", async () => {
  await withPage(
    { rolesRevision: 3, roles: [role("Reviewer"), role("Writer")] },
    async ({ host, confirms, act, current, refuseConfirm }) => {
      await act(() =>
        host.querySelector("[data-role-card='Writer'] [data-role-card-action='delete']").click(),
      );
      assert.match(confirms[0].title, /删除职位“Writer”/);
      assert.match(confirms[0].description, /已经用这个职位开的会话不受影响/);
      assert.deepEqual(
        current().roles.map((item) => item.id),
        ["Reviewer"],
      );
      refuseConfirm();
      await act(() =>
        host.querySelector("[data-role-card='Reviewer'] [data-role-card-action='delete']").click(),
      );
      assert.equal(current().roles.length, 1, "cancelled: nothing deleted");
    },
  );
});

test("starting a conversation hands the role to the host; a disabled role cannot", async () => {
  await withPage(
    { rolesRevision: 3, roles: [role("on"), role("off", { enabled: false })] },
    async ({ host, act, started }) => {
      await act(() =>
        host.querySelector("[data-role-card='on'] [data-role-card-action='start']").click(),
      );
      const off = host.querySelector("[data-role-card='off'] [data-role-card-action='start']");
      assert.equal(off.disabled, true);
      assert.match(off.textContent, /启用后才能用它开会话/);
      await act(() => off.click());
      assert.deepEqual(started, ["on"]);
    },
  );
});

test("without backend roles the page says so and offers no actions", async () => {
  await withPage({ roles: [] }, async ({ host }) => {
    assert.match(host.querySelector("[data-roles-unsupported]").textContent, /不支持职位/);
    assert.equal(host.querySelector("[data-roles-empty]"), null);
    assert.equal(host.querySelector("[data-roles-page-menu]"), null);
  });
});

test("hosts that cannot start a conversation from the page show no start item", async () => {
  await withPage(
    { rolesRevision: 1, roles: [role("on")] },
    async ({ host }) => {
      assert.ok(host.querySelector("[data-role-card='on']"));
      assert.equal(host.querySelector("[data-role-card-action='start']"), null);
    },
    { noStart: true },
  );
});
