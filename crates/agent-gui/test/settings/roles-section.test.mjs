// Settings → Roles: the list (avatar, name, duties, model, read-only mark, enable switch), adding
// and editing through the form, several roles enabled at once, and deleting after a confirmation
// that says existing sessions keep their role. The form's own checks are in roles-normalize.
// Assertions compare strings and booleans only.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const shared = (relative) =>
  fileURLToPath(new URL(`../../../agent-ui/src/${relative}`, import.meta.url));

async function fixture(initial, task) {
  const modal = { props: null };
  const confirms = [];
  const env = await createDomTestEnv({
    mocks: {
      [shared("components/IconSet.tsx")]: new Proxy({}, { get: () => () => null }),
      [shared("pages/settings/RoleModal.tsx")]: {
        RoleModal: (props) => {
          modal.props = props;
          return null;
        },
      },
      [shared("components/ui/confirm-action-popover.tsx")]: {
        ConfirmActionPopover: (props) => {
          confirms.push(props);
          return props.children(() => {});
        },
      },
    },
  });
  const { RolesSection } = env.loadModule("@liveagent/ui/pages/settings/RolesSection.tsx");
  const settingsModule = env.loadModule("src/lib/settings/index.ts");
  let settings = settingsModule.normalizeSettings(initial);
  const host = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(host);
  const render = () =>
    env.act(async () =>
      root.render(
        env.React.createElement(RolesSection, {
          settings,
          // Updaters run against the latest table, as the host's setSettings does.
          setSettings: (updater) => {
            settings = updater(settings);
          },
        }),
      ),
    );
  try {
    await render();
    await task({ env, host, modal, confirms, render, current: () => settings });
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
  }
}

const role = (id, extra = {}) => ({
  id,
  name: id,
  description: "",
  prompt: "",
  enabled: true,
  ...extra,
});

test("the list shows each role's avatar, name, duties, model and read-only mark", async () => {
  await fixture(
    {
      rolesRevision: 1,
      roles: [
        role("Reviewer", {
          description: "Reads diffs",
          avatar: { glyph: "🧐", color: "teal" },
          model: { provider: "nobody", model: "gpt-x" },
          access: "readonly",
        }),
        role("Writer", { enabled: false }),
      ],
    },
    async ({ host }) => {
      const rows = [...host.querySelectorAll("[data-role-row]")];
      assert.equal(rows.length, 2);
      assert.match(rows[0].textContent, /Reviewer/);
      assert.match(rows[0].textContent, /Reads diffs/);
      assert.match(rows[0].textContent, /gpt-x/);
      assert.match(rows[0].textContent, /只读/);
      assert.equal(rows[0].querySelector("[data-role-avatar]")?.getAttribute("data-role-avatar"), "teal");
      assert.match(rows[0].querySelector("[data-role-avatar]")?.textContent ?? "", /🧐/);
      assert.doesNotMatch(rows[1].textContent, /只读/);
      assert.match(rows[1].textContent, /用会话当前的模型/);
      assert.match(host.textContent, /2 个职位/);
    },
  );
});

test("an empty table invites a new role; a new role is enabled with a fresh valid ID", async () => {
  await fixture({ rolesRevision: 1, roles: [] }, async ({ host, modal, current, env }) => {
    assert.match(host.textContent, /还没有职位/);
    const add = [...host.querySelectorAll("button")].find((button) =>
      /新建职位/.test(button.textContent),
    );
    await env.act(async () => add.click());
    assert.ok(modal.props);
    assert.equal(modal.props.initialData, undefined);
    await env.act(async () =>
      modal.props.onSave({ name: "Reviewer", description: "", prompt: "p", access: "readonly" }),
    );
    const [created] = current().roles;
    assert.match(created.id, /^role-[A-Za-z0-9_-]+$/);
    assert.ok(created.id.length <= 64);
    assert.equal(created.enabled, true);
    assert.equal(created.access, "readonly");
    assert.equal(current().rolesRevision, 1, "the revision stays the base of the save");
  });
});

test("editing keeps the ID and the switch; several roles stay enabled at once", async () => {
  await fixture(
    { rolesRevision: 2, roles: [role("a"), role("b"), role("c", { enabled: false })] },
    async ({ host, modal, current, env }) => {
      const switches = host.querySelectorAll("[data-role-row] [role='switch']");
      await env.act(async () => switches[2].click());
      assert.deepEqual(
        current().roles.map((item) => item.enabled),
        [true, true, true],
      );
      const edit = host.querySelector("[data-role-row='b'] button[aria-label='编辑']");
      await env.act(async () => edit.click());
      assert.equal(modal.props.initialData.id, "b");
      await env.act(async () =>
        modal.props.onSave({ name: "Bee", description: "d", prompt: "p2" }),
      );
      const edited = current().roles.find((item) => item.id === "b");
      assert.equal(edited.name, "Bee");
      assert.equal(edited.enabled, true);
      assert.equal(current().roles.length, 3);
    },
  );
});

test("deleting asks first and says sessions with the role are not affected", async () => {
  await fixture(
    { rolesRevision: 3, roles: [role("Reviewer"), role("Writer")] },
    async ({ confirms, current, env }) => {
      const confirm = confirms.find((props) => /Reviewer/.test(props.title));
      assert.match(confirm.title, /删除职位“Reviewer”/);
      assert.match(String(confirm.description), /已经用这个职位开的会话不受影响/);
      assert.equal(current().roles.length, 2, "nothing is deleted before the confirmation");
      await env.act(async () => confirm.onConfirm());
      assert.deepEqual(
        current().roles.map((item) => item.id),
        ["Writer"],
      );
    },
  );
});
