// One card on the roles page: the lanyard strip in the avatar's color, the read-only mark, the
// disabled look and corner mark, the model line (or "follows the session"), duties clamped to
// three lines with the full text on hover, and the menu: enable / disable, start a conversation
// (shown only when the host can, greyed with the reason when the role cannot), delete.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const iconProxy = () =>
  new Proxy({}, { get: (_target, name) => (name === "__esModule" ? false : () => null) });

// The menu renders inline (no portal) so its items can be read and clicked.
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

async function withCard(task) {
  const ref = {};
  const env = await createDomTestEnv({
    mocks: {
      "../../components/IconSet": iconProxy(),
      "../../components/ui/dropdown-menu": menuMock(ref),
    },
  });
  ref.React = env.React;
  const { RoleCard } = env.loadModule("@liveagent/ui/pages/roles/RoleCard.tsx");
  const host = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(host);
  const render = (props) =>
    env.act(async () => root.render(env.React.createElement(RoleCard, props)));
  try {
    await task({ env, host, render });
  } finally {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
  }
}

const role = (extra = {}) => ({
  id: "preset-reviewer",
  name: "审查官",
  description: "审查改动",
  prompt: "p",
  enabled: true,
  ...extra,
});

function handlers(calls) {
  return {
    onEdit: () => calls.push("edit"),
    onSetEnabled: (enabled) => calls.push(["enabled", enabled]),
    onStart: () => calls.push("start"),
    onDelete: () => calls.push("delete"),
  };
}

test("an enabled read-only role shows its strip color, mark, duties and model", async () => {
  await withCard(async ({ host, render }) => {
    const description = "读改动和它影响到的代码；".repeat(30);
    await render({
      role: role({ access: "readonly", avatar: { glyph: "🔍", color: "teal" }, description }),
      modelLabel: "GPT X",
      saving: false,
      ...handlers([]),
    });
    const card = host.querySelector("[data-role-card='preset-reviewer']");
    assert.equal(card.getAttribute("data-role-enabled"), "true");
    const strip = card.querySelector("[data-role-card-strip]");
    assert.equal(strip.getAttribute("data-role-card-strip"), "teal");
    assert.match(strip.className, /\bbg-role-teal\b/);
    assert.doesNotMatch(strip.className, /opacity/);
    assert.equal(card.querySelector("[data-role-avatar]").textContent, "🔍");
    assert.match(card.querySelector("[data-role-card-readonly]").textContent, /只读/);
    assert.equal(card.querySelector("[data-role-card-disabled]"), null);
    const duties = card.querySelector("[data-role-card-description]");
    assert.match(duties.className, /\bline-clamp-3\b/);
    assert.equal(duties.getAttribute("title"), description, "the full text on hover");
    assert.equal(card.querySelector("[data-role-card-model]").textContent, "GPT X");
    // The name is never truncated.
    assert.doesNotMatch(card.querySelector("[data-role-card-name]").className, /truncate/);
  });
});

test("a disabled role fades, says so in the corner and cannot start a conversation", async () => {
  await withCard(async ({ host, render }) => {
    const calls = [];
    await render({
      role: role({ enabled: false }),
      modelLabel: "跟随会话",
      saving: false,
      startBlocked: "职位已停用，启用后才能用它开会话",
      ...handlers(calls),
    });
    const card = host.querySelector("[data-role-card]");
    assert.equal(card.getAttribute("data-role-enabled"), "false");
    assert.match(card.querySelector("[data-role-card-disabled]").textContent, /已停用/);
    assert.match(card.querySelector("[data-role-card-strip]").className, /opacity-40/);
    assert.equal(card.querySelector("[data-role-card-readonly]"), null);
    assert.equal(card.querySelector("[data-role-card-model]").textContent, "跟随会话");
    const start = card.querySelector("[data-role-card-action='start']");
    assert.equal(start.disabled, true);
    assert.match(start.textContent, /职位已停用/);
    start.click();
    const toggle = card.querySelector("[data-role-card-action='toggle']");
    assert.match(toggle.textContent, /启用/);
    toggle.click();
    assert.deepEqual(calls, [["enabled", true]]);
  });
});

test("the menu and the card call their handlers; no start item without the host's handler", async () => {
  await withCard(async ({ env, host, render }) => {
    const calls = [];
    await render({ role: role(), modelLabel: "m", saving: true, ...handlers(calls) });
    const card = host.querySelector("[data-role-card]");
    assert.equal(card.getAttribute("data-role-saving"), "true");
    assert.match(card.textContent, /保存中/);
    await env.act(async () => {
      card.querySelector("[data-role-card-action='toggle']").click();
      card.querySelector("[data-role-card-action='start']").click();
      card.querySelector("[data-role-card-action='delete']").click();
      card.querySelector("button[aria-label='编辑职位“审查官”']").click();
      card.querySelector("[data-role-card-action='edit']").click();
    });
    assert.deepEqual(calls, [["enabled", false], "start", "delete", "edit", "edit"]);
    assert.match(card.querySelector("[data-role-card-action='edit']").textContent, /编辑/);
    assert.match(
      card.querySelector("[data-role-card-menu]").getAttribute("aria-label"),
      /“审查官”的操作/,
    );

    const { onStart: _onStart, ...withoutStart } = handlers(calls);
    await render({ role: role(), modelLabel: "m", saving: false, ...withoutStart });
    assert.equal(host.querySelector("[data-role-card-action='start']"), null);
  });
});
