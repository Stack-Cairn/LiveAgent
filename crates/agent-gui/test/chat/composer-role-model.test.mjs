// The model a picked role brings: when it is not in the model list, or another model ends up
// selected, the composer says which model the session will use (no silent switch); the role's
// model shows in its hover text; a pane that only took focus on the first request still gets
// the switch; the switch is marked as the role's (not the default for new conversations); and a
// role without a model clears a pending reasoning level.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const shared = (relative) =>
  fileURLToPath(new URL(`../../../agent-ui/src/${relative}`, import.meta.url));

const roles = [
  {
    id: "lost",
    name: "Lost",
    description: "",
    prompt: "",
    enabled: true,
    model: { customProviderId: "gone", model: "old-model", reasoning: "high" },
  },
  {
    id: "coder",
    name: "Coder",
    description: "",
    prompt: "",
    enabled: true,
    model: { customProviderId: "p", model: "m2", reasoning: "high" },
  },
  { id: "plain", name: "Plain", description: "", prompt: "", enabled: true },
];

test("a role's model: unavailable, not selected, hover text, unfocused pane, reasoning reset", async () => {
  const env = await createDomTestEnv({
    mocks: {
      [shared("components/IconSet.tsx")]: new Proxy({}, { get: () => () => null }),
      [shared("components/ui/dropdown-menu.tsx")]: (() => {
        const pass = ({ children }) => children;
        return {
          DropdownMenu: pass,
          DropdownMenuTrigger: ({ render, children }) => ({
            ...render,
            props: { ...render.props, children },
          }),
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
  const { ComposerRoleControl } = env.loadModule(
    "@liveagent/ui/components/chat/ComposerRoleControl.tsx",
  );
  const state = { selectedValue: "p::m1", focused: true, selected: [], controls: [], focusAsks: 0 };
  function Probe() {
    return env.React.createElement(ComposerRoleControl, {
      conversationId: "draft",
      isSending: false,
      modelOptions: [
        { value: "p::m1", label: "P / m1", model: "m1", providerId: "p", providerName: "P", providerType: "codex" },
        { value: "p::m2", label: "P / m2", model: "m2", providerId: "p", providerName: "P", providerType: "codex" },
      ],
      selectedValue: state.selectedValue,
      // An unfocused pane's model control only focuses the pane (a new function each render).
      onSelectModel: state.focused
        ? (selection, options) => {
            state.selected.push([selection, options]);
            state.selectedValue = `${selection.customProviderId}::${selection.model}`;
          }
        : () => {
            state.focusAsks += 1;
            state.focused = true;
          },
      onChatRuntimeControlsChange: (patch) => state.controls.push(patch),
    });
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = env.createRoot(host);
  const render = () => env.act(async () => root.render(env.React.createElement(Probe)));
  const control = () => host.querySelector("[data-composer-role]");
  const option = (id) => host.querySelector(`[data-composer-role-option="${id}"]`);
  const note = () => host.querySelector("[data-composer-role-model-note]");
  try {
    await env.act(async () =>
      store.publishComposerRoles({ supported: true, roles, canChoose: (id) => id === "draft" }),
    );
    await render();
    // The list marks a role whose model is missing and names each role's model on hover.
    assert.match(option("lost").textContent, /old-model（当前不可用）/);
    assert.equal(option("coder").getAttribute("title"), "模型：P / m2");

    // Its model is not in the list: no switch, and the composer says which model is used.
    await env.act(async () => option("lost").click());
    await render();
    assert.deepEqual(state.selected, []);
    assert.equal(control().getAttribute("data-composer-role"), "chosen");
    assert.match(
      note().getAttribute("data-composer-role-model-note"),
      /模型 old-model 当前不可用，将使用 P \/ m1/,
    );
    assert.match(control().getAttribute("title"), /模型：old-model/);

    // A role without a model leaves the model and drops any reasoning still waiting.
    await env.act(async () => option("plain").click());
    await render();
    assert.equal(note(), null);
    assert.deepEqual(state.controls, []);

    // An unfocused pane: the first request only focuses it; the switch follows once it can.
    state.focused = false;
    await render();
    await env.act(async () => option("coder").click());
    await render();
    await render();
    assert.ok(state.focusAsks >= 1);
    assert.deepEqual(state.selected, [[{ customProviderId: "p", model: "m2" }, { fromRole: true }]]);
    await render();
    assert.equal(state.selectedValue, "p::m2");
    assert.deepEqual(state.controls, [{ thinkingEnabled: true, reasoning: "high" }]);
    assert.equal(note(), null);

    // Another model selected afterwards: the note says the role's model is not used.
    state.selectedValue = "p::m1";
    await render();
    assert.match(
      note().getAttribute("data-composer-role-model-note"),
      /绑定的模型是 P \/ m2，当前选的是 P \/ m1，将使用 P \/ m1/,
    );
  } finally {
    store.setPendingRole("draft", null);
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup();
    delete globalThis.__React;
  }
});
