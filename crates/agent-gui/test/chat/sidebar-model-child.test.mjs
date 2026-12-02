// Child sessions the model started carry a mark and a title hint on their sidebar row, and
// the row memo re-renders when a row's origin changes.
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

const listedItem = { id: "one", title: "Conversation", cwd: "/repo/a", createdAt: 1, updatedAt: 1 };

test("a child the model started carries a mark and a title hint", async () => {
  const row = mountRow({ item: { ...listedItem, origin: "model" } });
  try {
    const mark = row.container.querySelector("[data-sidebar-model-child]");
    assert.ok(mark);
    assert.equal(mark.getAttribute("aria-label"), "chat.childSessions.modelBadge");
    const titles = [...row.container.querySelectorAll("button[title]")].map((b) => b.getAttribute("title"));
    assert.ok(titles.includes("Conversation\nchat.childSessions.modelBadge"), titles.join(" | "));
    // The memo compares origin: a change re-renders the row.
    await row.set({ item: { ...listedItem, origin: "user" } });
    assert.equal(row.container.querySelector("[data-sidebar-model-child]"), null);
    await row.set({ item: { ...listedItem, origin: "model" }, isSelectionMode: true });
    assert.equal(row.container.querySelector("[data-sidebar-model-child]"), null, "hidden while selecting");
  } finally {
    await row.cleanup();
  }
});

test("a parent row shows both marks when its parent is missing too", async () => {
  const row = mountRow({ item: { ...listedItem, origin: "model" }, parentMissing: true });
  try {
    assert.ok(row.container.querySelector("[data-sidebar-model-child]"));
    assert.ok(row.container.querySelector("[data-sidebar-parent-missing]"));
  } finally {
    await row.cleanup();
  }
});