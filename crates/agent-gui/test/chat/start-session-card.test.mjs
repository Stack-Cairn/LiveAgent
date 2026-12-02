// The StartSession card in the parent conversation (running, waiting on you, finished, not
// started) and its "Open" button; the delegated task in the child with its link back; the
// sidebar mark on children the model started; and a folded parent showing its children's
// running and waiting marks.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

let ReactForIcons;
const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": new Proxy(
      {},
      {
        get: () =>
          function Icon(props) {
            const { className: _className, ...rest } = props ?? {};
            return ReactForIcons.createElement("svg", rest);
          },
      },
    ),
    "../IconSet": new Proxy(
      {},
      {
        get: () =>
          function Icon(props) {
            const { className: _className, ...rest } = props ?? {};
            return ReactForIcons.createElement("svg", rest);
          },
      },
    ),
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
    "../../i18n/index": { useLocale: () => ({ t: (key) => key }) },
  },
});
const { React, act, createRoot } = env;
ReactForIcons = React;
const activity = env.loadModule("@liveagent/ui/lib/chat/childSessionActivity.ts");
const { StartSessionToolCard } = env.loadModule(
  "@liveagent/ui/components/chat/assistant-bubble/StartSessionToolCard.tsx",
);
const { DelegatedTaskMessage } = env.loadModule(
  "@liveagent/ui/components/chat/DelegatedTaskMessage.tsx",
);

const parent = { id: "parent", title: "Refactor", sessionId: "kb-parent", createdAt: 1, updatedAt: 1 };
const child = {
  id: "child",
  title: "Find typos",
  sessionId: "kb-child",
  parentId: "parent",
  origin: "model",
  createdAt: 1,
  updatedAt: 1,
};

const startedResult = {
  toolCallId: "call-1",
  toolName: "StartSession",
  content: [
    {
      type: "text",
      text: JSON.stringify({
        session_id: "kb-child",
        title: "Find typos",
        status: "started",
        client_request_id: "child-kb-child-task",
        run_id: "run-1",
      }),
    },
  ],
  isError: false,
};

const call = { type: "toolCall", id: "call-1", name: "StartSession", arguments: { title: "Find typos" } };

function mount(initial) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const opened = [];
  let setState;
  function Harness() {
    const [state, update] = React.useState(initial);
    setState = update;
    activity.usePublishChildSessionActivity({
      currentId: state.currentId ?? "parent",
      items: state.items ?? [parent, child],
      running: state.running ?? new Set(),
      approvals: state.approvals ?? new Set(),
      questions: state.questions,
      resolveSessionId: state.resolveSessionId,
      open: (id) => opened.push(id),
    });
    return React.createElement(
      React.Fragment,
      null,
      state.card
        ? React.createElement(StartSessionToolCard, {
            item: { toolCall: call, toolResult: state.result },
            isRunning: state.isRunning === true,
          })
        : null,
      state.delegated ? React.createElement(DelegatedTaskMessage, { text: state.delegated }) : null,
    );
  }
  act(() => root.render(React.createElement(Harness)));
  return {
    container,
    opened,
    card: () => container.querySelector("[data-start-session-card]"),
    async set(next) {
      await act(async () => setState((current) => ({ ...current, ...next })));
    },
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

test("the card follows the child's state and opens it", async () => {
  const view = mount({ card: true, result: startedResult, running: new Set(["child"]) });
  try {
    assert.equal(view.card().dataset.startSessionState, "running");
    assert.match(view.card().textContent, /Find typos/);
    assert.match(view.card().textContent, /chat\.childSessions\.card\.running/);

    await view.set({ approvals: new Set(["child"]) });
    assert.equal(view.card().dataset.startSessionState, "awaiting");

    await view.set({ approvals: new Set(), questions: new Set(["child"]) });
    assert.equal(view.card().dataset.startSessionState, "awaiting", "a question waits on you too");

    await view.set({ questions: new Set(), running: new Set() });
    assert.equal(view.card().dataset.startSessionState, "finished");

    await act(async () => view.container.querySelector("[data-start-session-open]").click());
    assert.deepEqual(view.opened, ["child"]);
  } finally {
    await view.cleanup();
  }
});

test("a child the list has not loaded is found through the host's mapping, else shown finished", async () => {
  const view = mount({ card: true, result: startedResult, items: [parent] });
  try {
    assert.equal(view.card().dataset.startSessionState, "finished");
    assert.equal(view.container.querySelector("[data-start-session-open]"), null);
    await view.set({
      resolveSessionId: (sessionId) => (sessionId === "kb-child" ? "child" : undefined),
      running: new Set(["child"]),
    });
    assert.equal(view.card().dataset.startSessionState, "running");
    await act(async () => view.container.querySelector("[data-start-session-open]").click());
    assert.deepEqual(view.opened, ["child"]);
  } finally {
    await view.cleanup();
  }
});

test("a declined or failed call shows what the tool returned and no open button", async () => {
  const declined = {
    ...startedResult,
    content: [{ type: "text", text: "The user declined this child session. Skip this task unless they ask again." }],
  };
  const view = mount({ card: true, result: declined });
  try {
    assert.equal(view.card().dataset.startSessionState, "notStarted");
    assert.match(view.container.querySelector("[data-start-session-result]").textContent, /declined/);
    assert.equal(view.container.querySelector("[data-start-session-open]"), null);
    await view.set({ result: undefined, isRunning: true });
    assert.equal(view.card().dataset.startSessionState, "starting");
    assert.match(view.card().textContent, /Find typos/, "the title comes from the arguments");
  } finally {
    await view.cleanup();
  }
});

test("the delegated task names its parent and links back to it", async () => {
  const view = mount({ currentId: "child", delegated: "Find the typos in README.md" });
  try {
    const block = view.container.querySelector("[data-delegated-task]");
    assert.ok(block);
    assert.match(block.textContent, /chat\.childSessions\.delegated\.heading/);
    assert.match(block.textContent, /Find the typos in README\.md/);
    await act(async () => view.container.querySelector("[data-delegated-open-parent]").click());
    assert.deepEqual(view.opened, ["parent"]);
    // A conversation without a listed parent has no link.
    await view.set({ currentId: "parent" });
    assert.equal(view.container.querySelector("[data-delegated-open-parent]"), null);
  } finally {
    await view.cleanup();
  }
});

test("a folded parent carries its hidden children's running and waiting marks", () => {
  const loader = createTsModuleLoader();
  const families = loader.loadModule("@liveagent/ui/lib/sidebar/families.ts");
  const grandchild = { ...child, id: "grandchild", parentId: "child", sessionId: "kb-g" };
  const rows = families.flattenSidebarFamilies(families.buildSidebarFamilies([parent, child, grandchild]), [
    "parent",
  ]);
  assert.equal(rows.length, 1);
  assert.deepEqual(rows[0].hiddenIds, ["child", "grandchild"]);
  assert.equal(families.familyHas(rows[0], "parent", new Set(["grandchild"])), true);
  assert.equal(families.familyHas(rows[0], "parent", new Set()), false);
  const open = families.flattenSidebarFamilies(families.buildSidebarFamilies([parent, child]), []);
  assert.equal("hiddenIds" in open[0], false, "an unfolded parent shows only its own state");
  assert.equal(families.familyHas(open[0], "parent", new Set(["child"])), false);
  assert.equal(families.familyHas(undefined, "x", new Set(["x"])), true);
});

test("history marks the delegated task message, not a user bubble or a notice", () => {
  const storage = new Map();
  globalThis.localStorage = {
    getItem: (key) => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => storage.set(key, String(value)),
    removeItem: (key) => storage.delete(key),
  };
  const loader = createTsModuleLoader();
  const { convertMessages } = loader.loadModule("src/lib/kbrain/history.ts");
  const [task, reply] = convertMessages([
    { id: "m1", role: "user", content: [{ type: "text", text: "Find the typos" }], origin: "delegated" },
    { id: "m2", role: "user", content: [{ type: "text", text: "thanks" }] },
  ]);
  assert.equal(task.liveAgentDelegatedTask, true);
  assert.equal(task.liveAgentBackgroundNotice, undefined);
  assert.equal(reply.liveAgentDelegatedTask, undefined);
});