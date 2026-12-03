// Sidebar rows inside a child-session family: indentation, the fold button, the
// "Start child session" menu entry, the parent-missing mark, and the memo comparator
// re-rendering the row when any of the new props change.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

let ReactForIcons;
const env = await createDomTestEnv({
  mocks: {
    // Icons render a real <svg> so marks built from them can be found in the DOM.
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
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
    "@liveagent/app/lib/settings": {
      DEFAULT_WORKSPACE_PROJECT_ID: "default",
      workspaceProjectPathKey: (path) => path,
    },
  },
});
const { React, act, createRoot } = env;
ReactForIcons = React;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const { SidebarProvider } = env.loadModule("@liveagent/ui/components/ui/sidebar.tsx");
const { HistoryRow } = env.loadModule("@liveagent/ui/components/chat/ChatHistorySidebarRows.tsx");

function mountRow(initial = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const calls = { selected: [], toggled: [], started: [] };
  let setOverrides;
  function Harness() {
    const [menuOpen, setMenuOpen] = React.useState(false);
    const [overrides, update] = React.useState(initial);
    setOverrides = update;
    return React.createElement(HistoryRow, {
      item: { id: "one", title: "Conversation", cwd: "/repo/a", createdAt: 1, updatedAt: 1 },
      isActive: false, isBusy: false, isRunning: false, isDeleteDisabled: false,
      isSelectionMode: false, isInteractionDisabled: false, isMobileMenuLayout: false,
      isPendingDelete: false, menuOpen, menuSide: "right",
      onMenuOpenChange: (_id, open) => setMenuOpen(open),
      onSetPendingDelete() {},
      onSelectConversation: (id) => calls.selected.push(id),
      onSelectForBulk() {},
      onMoveToWorkspace() {},
      onDeleteConversation() {},
      isRenaming: false, renameDraft: "",
      onStartRenaming() {}, onRenameDraftChange() {}, onCommitRename() {}, onCancelRename() {},
      onSetPinned() {}, onEnterSelectionMode() {},
      moveWorkspaces: [],
      onToggleChildren: (id) => calls.toggled.push(id),
      onStartChild: (id) => calls.started.push(id),
      ...overrides,
    });
  }
  act(() => root.render(React.createElement(SidebarProvider, null, React.createElement(Harness))));
  return {
    container, calls,
    row: () => container.querySelector('[data-conversation-id="one"]'),
    toggle: () => container.querySelector("[data-sidebar-family-toggle]"),
    async set(next) {
      await act(async () => setOverrides((current) => ({ ...current, ...next })));
    },
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

async function click(element) {
  assert.ok(element, "the control must be reachable");
  await act(async () => element.click());
}

const menuItem = (label) =>
  [...document.querySelectorAll('[role="menuitem"]')].find((element) => element.textContent === label);

async function openMenu(row) {
  await click(row.container.querySelector('[aria-label="chat.conversationMore"]'));
}

const listed = { id: "one", title: "Conversation", cwd: "/repo/a", createdAt: 1, updatedAt: 1 };

test("rows indent by family level and the third level adds half a step", async () => {
  const row = mountRow();
  try {
    assert.equal(row.row().style.paddingLeft, "", "a top-level row keeps its own padding");
    assert.equal(row.toggle(), null);
    await row.set({ depth: 1 });
    // jsdom serializes calc() terms in its own order; accept either.
    assert.match(row.row().style.paddingLeft, /^calc\((0\.25rem \+ 12px|12px \+ 0\.25rem)\)$/);
    assert.equal(row.row().dataset.familyDepth, "1");
    await row.set({ depth: 2 });
    assert.match(row.row().style.paddingLeft, /^calc\((0\.25rem \+ 18px|18px \+ 0\.25rem)\)$/);
    // The title stays a full-width, readable button next to the slot.
    assert.ok(row.container.querySelector('button[title="Conversation"]'));
  } finally {
    await row.cleanup();
  }
});

test("a parent shows a fold button that folds without opening the conversation", async () => {
  const row = mountRow({ hasChildren: true });
  try {
    assert.equal(row.toggle().getAttribute("aria-expanded"), "true");
    assert.equal(row.toggle().getAttribute("aria-label"), "chat.childSessions.collapse");
    await click(row.toggle());
    assert.deepEqual(row.calls.toggled, ["one"]);
    assert.deepEqual(row.calls.selected, [], "folding must not select the row");

    await row.set({ childrenCollapsed: true });
    assert.equal(row.toggle().getAttribute("aria-expanded"), "false");
    assert.equal(row.toggle().getAttribute("aria-label"), "chat.childSessions.expandChildren");

    await row.set({ onToggleChildren: undefined });
    assert.equal(row.toggle(), null, "without a host to save the fold there is no button");
  } finally {
    await row.cleanup();
  }
});

test("the start-child menu entry follows canStartChild, pending rows and the host callback", async () => {
  const row = mountRow({ canStartChild: true });
  try {
    await openMenu(row);
    await click(menuItem("chat.childSessions.start"));
    assert.deepEqual(row.calls.started, ["one"]);
    assert.deepEqual(row.calls.selected, []);
    assert.equal(document.querySelector('[role="menu"]'), null, "choosing the entry closes the menu");

    // The menu stays open while the row re-renders with each case.
    await openMenu(row);
    for (const [label, change] of [
      ["canStartChild false", { canStartChild: false }],
      ["pending row", { canStartChild: true, item: { ...listed, isPending: true } }],
      ["no host callback", { canStartChild: true, item: listed, onStartChild: undefined }],
    ]) {
      await row.set(change);
      assert.ok(menuItem("chat.conversationBulkSelect"), `${label}: the menu is open`);
      assert.equal(menuItem("chat.childSessions.start"), undefined, `${label}: no start-child entry`);
    }
  } finally {
    await row.cleanup();
  }
});

test("a child whose parent is not listed carries a mark and an explanation in its title", async () => {
  const row = mountRow({ parentMissing: true });
  try {
    const mark = row.container.querySelector("[data-sidebar-parent-missing]");
    assert.ok(mark);
    assert.equal(mark.getAttribute("aria-label"), "chat.childSessions.parentMissing");
    // A raw newline is not valid inside a CSS attribute selector; compare the attribute.
    const titles = [...row.container.querySelectorAll("button[title]")].map((b) => b.getAttribute("title"));
    assert.ok(titles.includes("Conversation\nchat.childSessions.parentMissingTitle"), titles.join(" | "));
    await row.set({ parentMissing: false });
    assert.equal(row.container.querySelector("[data-sidebar-parent-missing]"), null);
    assert.ok(row.container.querySelector('button[title="Conversation"]'));
  } finally {
    await row.cleanup();
  }
});

test("the memo comparator re-renders the row for every new family prop", async () => {
  const row = mountRow();
  try {
    await row.set({ depth: 1 });
    assert.equal(row.row().dataset.familyDepth, "1", "depth");
    await row.set({ hasChildren: true });
    assert.ok(row.toggle(), "hasChildren");
    await row.set({ childrenCollapsed: true });
    assert.equal(row.toggle().getAttribute("aria-expanded"), "false", "childrenCollapsed");
    const replacedToggle = [];
    await row.set({ onToggleChildren: (id) => replacedToggle.push(id) });
    await click(row.toggle());
    assert.deepEqual(replacedToggle, ["one"], "onToggleChildren");
    await row.set({ parentMissing: true });
    assert.ok(row.container.querySelector("[data-sidebar-parent-missing]"), "parentMissing");
    await openMenu(row);
    assert.equal(menuItem("chat.childSessions.start"), undefined);
    await row.set({ canStartChild: true });
    assert.ok(menuItem("chat.childSessions.start"), "canStartChild");
    const replacedStart = [];
    await row.set({ onStartChild: (id) => replacedStart.push(id) });
    await click(menuItem("chat.childSessions.start"));
    assert.deepEqual(replacedStart, ["one"], "onStartChild");
    assert.deepEqual(row.calls.started, []);
  } finally {
    await row.cleanup();
  }
});
