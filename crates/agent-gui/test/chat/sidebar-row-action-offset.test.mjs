import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

// The sidebar row actions reuse SidebarMenuAction, whose base classes position
// it absolutely at `top-1.5 right-1`. The rows keep the actions in flow with
// `relative`; under relative positioning any leftover top/right offset shifts
// the button off its slot (6px down, 4px left), so the merged class list must
// also reset both offsets. Render the real rows so the real `cn` merge and the
// real DOM structure (peer siblings) are what gets checked.
const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": new Proxy({}, { get: () => () => null }),
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
    "@liveagent/app/lib/settings": {
      DEFAULT_WORKSPACE_PROJECT_ID: "default",
      workspaceProjectPathKey: (path) => path,
    },
  },
});
const { React, act, createRoot } = env;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
const { SidebarProvider, SidebarMenuAction } = env.loadModule(
  "@liveagent/ui/components/ui/sidebar.tsx",
);
const { HistoryRow, ProjectRow } = env.loadModule(
  "@liveagent/ui/components/chat/ChatHistorySidebarRows.tsx",
);
const { PROJECT_ICON_BUTTON_CLASS } = env.loadModule(
  "@liveagent/ui/components/chat/ChatHistorySidebarStyles.ts",
);
const { cn } = env.loadModule("@liveagent/ui/lib/shared/utils.ts");

// Tailwind's `peer-data-[size=*]/menu-button:top-*` variants compile to
// `:where(.peer\/menu-button)[data-size=*] ~ *`, i.e. they only reach a later
// sibling of the menu button itself.
const PEER_MENU_BUTTON_SIBLING = ":where(.peer\\/menu-button)[data-size] ~ *";

// Unprefixed offset utilities with a non-zero value (`top-1.5`, `right-1`,
// `-top-px`, `inset-x-2`...). Zero resets (`top-0`, `inset-0`) are fine, and so
// is having no offset class at all: relative positioning then has no shift.
const NONZERO_OFFSET = /^-?(?:top|right|bottom|left|start|end|inset(?:-[xy])?)-(?!0$)\S+$/;

function offsetProblems(element) {
  const classes = element.className.split(/\s+/).filter(Boolean);
  const problems = [];
  // Relative (not static) so the coarse-pointer ::before hit area anchors to it.
  if (!classes.includes("relative")) problems.push("not relative");
  if (!classes.includes("touch-hit")) problems.push("lost touch-hit");
  if (classes.includes("absolute")) problems.push("still absolute");
  for (const name of classes) {
    if (NONZERO_OFFSET.test(name)) problems.push(`keeps ${name}`);
  }
  if (element.matches(PEER_MENU_BUTTON_SIBLING)) {
    problems.push("a peer-data-[size] top-* variant can still apply");
  }
  return problems;
}

function mount(element) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(React.createElement(SidebarProvider, null, element)));
  return {
    container,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

function byLabel(container, label) {
  const element = container.querySelector(`button[aria-label="${label}"]`);
  assert.ok(element, `button ${label} rendered`);
  return element;
}

const noop = () => {};

test("the check catches the pre-fix class string (relative without offset reset)", async () => {
  const mounted = mount(
    React.createElement(SidebarMenuAction, {
      type: "button",
      "aria-label": "old",
      className: cn(PROJECT_ICON_BUTTON_CLASS, "relative after:hidden"),
    }),
  );
  try {
    const problems = offsetProblems(byLabel(mounted.container, "old"));
    assert.ok(problems.includes("keeps top-1.5"), problems.join(", "));
    assert.ok(problems.includes("keeps right-1"), problems.join(", "));
  } finally {
    await mounted.cleanup();
  }
});

test("conversation row pin and more actions sit in their slot with no inherited offset", async () => {
  const mounted = mount(
    React.createElement(HistoryRow, {
      item: { id: "one", title: "Conversation", cwd: "/repo/a", createdAt: 1, updatedAt: 1 },
      isActive: false, isBusy: false, isRunning: false, isDeleteDisabled: false,
      isSelectionMode: false, isInteractionDisabled: false, isMobileMenuLayout: false,
      isPendingDelete: false, menuOpen: false, menuSide: "right",
      onMenuOpenChange: noop, onSetPendingDelete: noop, onSelectConversation: noop,
      onSelectForBulk: noop, onMoveToWorkspace: noop, onDeleteConversation: noop,
      isRenaming: false, renameDraft: "", onStartRenaming: noop, onRenameDraftChange: noop,
      onCommitRename: noop, onCancelRename: noop, onSetPinned: noop, onEnterSelectionMode: noop,
      moveWorkspaces: [],
    }),
  );
  try {
    // The row really has a peer menu button with data-size, so the sibling
    // check below is not vacuous.
    assert.ok(mounted.container.querySelector(".peer\\/menu-button[data-size]"));
    for (const label of ["chat.conversationPin", "chat.conversationMore"]) {
      assert.deepEqual(offsetProblems(byLabel(mounted.container, label)), [], label);
    }
  } finally {
    await mounted.cleanup();
  }
});

test("workspace row new-conversation and more actions sit in their slot with no inherited offset", async () => {
  const mounted = mount(
    React.createElement(ProjectRow, {
      project: { id: "a", name: "Alpha", path: "/repo/a" },
      isActive: false, isMissing: false, isRunning: false, pendingAction: null,
      isInteractionDisabled: false, isArchived: false, canArchive: true,
      menuOpen: false, onMenuOpenChange: noop, onNewConversation: noop,
      onSelectProject: noop, onConfigureProject: noop, onSetProjectPinned: noop,
      onRemoveProject: noop, onArchiveProject: noop, onUnarchiveProject: noop,
      onSetPendingAction: noop,
    }),
  );
  try {
    assert.ok(mounted.container.querySelector(".peer\\/menu-button[data-size]"));
    for (const label of ["chat.newConversation", "chat.workspaceMore"]) {
      assert.deepEqual(offsetProblems(byLabel(mounted.container, label)), [], label);
    }
  } finally {
    await mounted.cleanup();
  }
});
