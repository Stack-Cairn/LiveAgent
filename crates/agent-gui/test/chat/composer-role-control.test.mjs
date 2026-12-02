// The composer's role picker: the four states (new conversation without and with a pick, a
// session with a role, a session without one), hiding without roles or the capability, the
// model and reasoning a role with a model sets, the "set by role" note, and keeping a pick
// whose role was disabled (it blocks sending). The menu is rendered inline so its items can be
// clicked.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const shared = (relative) =>
  fileURLToPath(new URL(`../../../agent-ui/src/${relative}`, import.meta.url));

const roles = [
  {
    id: "reviewer",
    name: "Reviewer",
    description: "Reads diffs",
    prompt: "",
    enabled: true,
    avatar: { glyph: "🧐", color: "teal" },
    model: { customProviderId: "p", model: "m2", reasoning: "high" },
    access: "readonly",
  },
  { id: "writer", name: "Writer", description: "", prompt: "", enabled: true },
  { id: "off", name: "Disabled", description: "", prompt: "", enabled: false },
];

async function fixture(task) {
  const env = await createDomTestEnv({
    mocks: {
      [shared("components/IconSet.tsx")]: new Proxy({}, { get: () => () => null }),
      [shared("components/ui/dropdown-menu.tsx")]: (() => {
        const pass = ({ children }) => children;
        return {
          DropdownMenu: pass,
          DropdownMenuTrigger: ({ render, children }) => ({ ...render, props: { ...render.props, children } }),
          DropdownMenuContent: ({ children }) => children,
          DropdownMenuSeparator: () => null,
          DropdownMenuItem: ({ children, onSelect, className: _c, ...props }) =>
            globalThis.__React.createElement("button", { ...props, onClick: onSelect }, children),
        };
      })(),
    },
  });
  globalThis.__React = env.React;
  const store = env.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");
  const activity = env.loadModule("@liveagent/ui/lib/chat/childSessionActivity.ts");
  const { ComposerRoleControl, useComposerRole } = env.loadModule(
    "@liveagent/ui/components/chat/ComposerRoleControl.tsx",
  );
  const state = {
    conversationId: "draft",
    rows: [],
    selectedValue: "p::m1",
    isSending: false,
    selected: [],
    controls: [],
    label: "",
  };
  const choosable = new Set(["draft"]);
  function Probe() {
    activity.usePublishChildSessionActivity({
      currentId: state.conversationId,
      items: state.rows,
      running: new Set(),
      approvals: new Set(),
    });
    const role = useComposerRole({
      conversationId: state.conversationId,
      selectedValue: state.selectedValue,
      currentModelLabel: "P / m",
    });
    state.label = role.label;
    state.blocked = role.sendBlockedReason;
    return env.React.createElement(ComposerRoleControl, {
      conversationId: state.conversationId,
      isSending: state.isSending,
      modelOptions: [
        { value: "p::m1", label: "P / m1", model: "m1", providerId: "p", providerName: "P", providerType: "codex" },
        { value: "p::m2", label: "P / m2", model: "m2", providerId: "p", providerName: "P", providerType: "codex" },
      ],
      selectedValue: state.selectedValue,
      onSelectModel: (selection) => {
        state.selected.push(selection);
        state.selectedValue = `${selection.customProviderId}::${selection.model}`;
      },
      onChatRuntimeControlsChange: (patch) => state.controls.push(patch),
    });
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(host);
  const render = () => env.act(async () => root.render(env.React.createElement(Probe)));
  const publish = (overrides = {}) =>
    env.act(async () =>
      store.publishComposerRoles({
        supported: true,
        roles,
        canChoose: (id) => choosable.has(id),
        ...overrides,
      }),
    );
  try {
    await publish();
    await render();
    await task({ env, host, store, state, render, publish, choosable });
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
    delete globalThis.__React;
  }
}

const control = (host) => host.querySelector("[data-composer-role]");
const option = (host, id) => host.querySelector(`[data-composer-role-option="${id}"]`);

test("a new conversation offers the enabled roles and a no-role entry", async () => {
  await fixture(async ({ host }) => {
    assert.equal(control(host)?.getAttribute("data-composer-role"), "choose");
    assert.match(control(host).textContent, /职位/);
    assert.ok(option(host, "reviewer"));
    assert.ok(option(host, "writer"));
    assert.equal(option(host, "off"), null, "a disabled role is not offered");
    assert.match(option(host, "reviewer").textContent, /Reads diffs/);
    assert.match(option(host, "reviewer").textContent, /P \/ m2/);
    assert.match(option(host, "reviewer").textContent, /只读/);
    assert.ok(option(host, ""));
  });
});

test("picking a role with a model switches the composer's model, then its reasoning", async () => {
  await fixture(async ({ host, env, store, state, render }) => {
    await env.act(async () => option(host, "reviewer").click());
    assert.equal(store.pendingRoleId("draft"), "reviewer");
    assert.deepEqual(state.selected, [{ customProviderId: "p", model: "m2" }]);
    await render();
    assert.deepEqual(state.controls, [{ thinkingEnabled: true, reasoning: "high" }]);
    assert.equal(control(host).getAttribute("data-composer-role"), "chosen");
    assert.match(control(host).textContent, /Reviewer/);
    assert.match(state.label, /由职位决定/);
    // A manual model change wins; the note goes away.
    state.selectedValue = "p::m1";
    await render();
    assert.doesNotMatch(state.label, /由职位决定/);
    // The pick can be changed or cleared before the first message.
    await env.act(async () => option(host, "writer").click());
    assert.equal(store.pendingRoleId("draft"), "writer");
    assert.equal(state.selected.length, 1, "a role without a model keeps the model");
    await env.act(async () => option(host, "").click());
    assert.equal(store.pendingRoleId("draft"), undefined);
  });
});

test("after the first message the session's role is shown read-only; without one nothing", async () => {
  await fixture(async ({ host, state, render, choosable }) => {
    state.conversationId = "sent";
    state.rows = [
      {
        id: "sent",
        title: "t",
        providerId: "p",
        model: "m",
        createdAt: 1,
        updatedAt: 1,
        role: { id: "gone", name: "Deleted role", avatar: { glyph: "🛠️", color: "red" }, access: "readonly" },
      },
    ];
    choosable.delete("sent");
    await render();
    assert.equal(control(host)?.getAttribute("data-composer-role"), "locked");
    assert.match(control(host).textContent, /Deleted role/);
    assert.match(control(host).getAttribute("title"), /职位在创建时定下，不能更换/);
    assert.equal(option(host, "reviewer"), null, "no menu");
    state.rows = [{ ...state.rows[0], role: undefined }];
    await render();
    assert.equal(control(host), null);
  });
});

test("the picker hides without the capability or enabled roles; a stale pick stays and blocks sending", async () => {
  await fixture(async ({ host, store, publish, render, env, state }) => {
    await publish({ supported: false });
    await render();
    assert.equal(control(host), null);
    await publish({ roles: roles.map((role) => ({ ...role, enabled: false })) });
    await render();
    assert.equal(control(host), null);
    await publish();
    await env.act(async () => store.setPendingRole("draft", "writer"));
    await render();
    assert.equal(control(host).getAttribute("data-composer-role"), "chosen");
    assert.equal(state.blocked, null);
    // The role was disabled elsewhere: the pick stays, says why, and the send is blocked until
    // the user removes or changes it (a session is never created without the picked role).
    await publish({ roles: roles.map((role) => (role.id === "writer" ? { ...role, enabled: false } : role)) });
    await render();
    assert.equal(store.pendingRoleId("draft"), "writer");
    assert.equal(control(host).getAttribute("data-composer-role"), "unavailable");
    assert.match(state.blocked, /职位“Writer”现在不可用/);
    // The backend lost roles: same.
    await publish({ supported: false });
    await render();
    assert.equal(store.pendingRoleId("draft"), "writer");
    assert.equal(control(host).getAttribute("data-composer-role"), "unavailable");
    assert.match(state.blocked, /消息没有发送/);
    // Removing the role lets the message go without one.
    await env.act(async () => option(host, "").click());
    await render();
    assert.equal(store.pendingRoleId("draft"), undefined);
    assert.equal(state.blocked, null);
    assert.equal(control(host), null);
  });
});

test("while the first message is sending the pick is shown, not editable", async () => {
  await fixture(async ({ host, env, store, state, render }) => {
    await env.act(async () => store.setPendingRole("draft", "writer"));
    state.isSending = true;
    await render();
    assert.equal(control(host).getAttribute("data-composer-role"), "locked");
    assert.match(control(host).textContent, /Writer/);
    assert.equal(store.pendingRoleId("draft"), "writer");
  });
});
