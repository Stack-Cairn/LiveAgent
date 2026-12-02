// Desktop child sessions with the real modules:
// - an unsent child draft (pending row + relation) under a parent that is being deleted;
// - the parent-missing mark of a nested row, rendered with icons that produce DOM.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const backendDeletes = [];
const env = await createDomTestEnv({
  mocks: {
    // Icons render a real <svg> so marks built from them can be found in the DOM.
    "@liveagent/ui/components/IconSet": new Proxy(
      {},
      {
        get: () =>
          function Icon(props) {
            const { React } = globalThis.__iconReact;
            const { className: _className, ...rest } = props ?? {};
            return React.createElement("svg", rest);
          },
      },
    ),
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
    "@liveagent/app/lib/settings": {
      DEFAULT_WORKSPACE_PROJECT_ID: "default",
      workspaceProjectPathKey: (path) => path,
    },
    // K-brain answers every delete it receives.
    "./client": {
      createKBrainClient: () => ({
        deleteSession: async (id) => {
          backendDeletes.push(id);
          return { ok: true };
        },
      }),
    },
    "./sessionSyncState": {
      setKBrainMutationSync() {},
      confirmKBrainMutation: async () => {},
      hasKBrainMutationSync: () => false,
    },
  },
});
const { React, act, createRoot } = env;
globalThis.__iconReact = { React };
globalThis.localStorage = window.localStorage;
window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });

const mapping = env.loadModule("src/lib/kbrain/mapping.ts");
const history = env.loadModule("src/lib/kbrain/history.ts");
const relations = env.loadModule("src/lib/kbrain/childSessionRelations.ts");
const childSessions = env.loadModule("src/lib/kbrain/childSessions.ts");
const { createPendingHistoryItem } = env.loadModule("src/lib/chat/page/chatPageHelpers.ts");
const { deleteSidebarConversations } = env.loadModule("@liveagent/ui/lib/sidebar/batchDelete.ts");
const { useSidebarFamilyDelete } = env.loadModule(
  "@liveagent/ui/components/chat/ChatHistorySidebarFamilyDelete.tsx",
);

const button = (label) =>
  [...document.querySelectorAll("button")].find((element) => element.textContent === label);
async function click(label) {
  const element = button(label);
  assert.ok(element, `${label} is offered`);
  await act(async () => element.click());
}
async function settle() {
  for (let index = 0; index < 5; index += 1) {
    await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
  }
}

// The parent has a K-brain session; the user opened "Start child session" on it and has not
// sent anything yet, so the child is only a pending row plus the in-memory relation.
function parentWithUnsentChild() {
  localStorage.clear();
  backendDeletes.length = 0;
  mapping.setKBrainSessionId("local-parent", "kb-parent");
  relations.recordChildConversation("local-draft", "local-parent");
  const parent = {
    id: "local-parent", title: "Parent", providerId: "p", model: "m", cwd: "/repo/a",
    sessionId: "kb-parent", createdAt: 1, updatedAt: 1, messageCount: 2,
  };
  const draft = createPendingHistoryItem({
    conversationId: "local-draft", title: "New chat", providerId: "p", model: "m",
    sessionId: "local-draft", cwd: "/repo/a", createdAt: 2, updatedAt: 2, parentId: "local-parent",
  });
  return [parent, draft];
}

function mountFamilyDelete(items) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const hook = {};
  function Harness() {
    Object.assign(hook, useSidebarFamilyDelete({
      items,
      isRunning: () => false,
      // What ChatSidebarContainer passes: store.remove, which resolves false when the
      // backend delete (deleteChatHistory -> deleteKBrainHistory) throws.
      deleteConversations: (ids, options) =>
        deleteSidebarConversations(
          ids,
          (id) => history.deleteKBrainHistory(id).then(() => true, () => false),
          options,
        ),
      stopConversation: async () => true,
    }));
    return hook.dialog ?? null;
  }
  act(() => root.render(React.createElement(Harness)));
  return {
    hook,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

test("deleting a parent with children removes it even when one child is an unsent draft", async () => {
  const items = parentWithUnsentChild();
  const mounted = mountFamilyDelete(items);
  try {
    assert.equal(mounted.hook.descendantCount(["local-parent"]), 1, "the draft counts as a child");
    await act(async () => {
      mounted.hook.request("local-parent", () => assert.fail("not the only-this path"));
    });
    await click("chat.childSessions.delete.withChildren");
    await settle();
    assert.equal(
      document.querySelector('[role="alertdialog"]')?.textContent?.includes(
        "chat.childSessions.delete.interrupted",
      ) ?? false,
      false,
      "the delete must not stop at the draft that has no K-brain session",
    );
    assert.deepEqual(backendDeletes, ["kb-parent"], "the parent's K-brain session is deleted");
  } finally {
    await mounted.cleanup();
    relations.clearChildConversation("local-draft");
  }
});

test("after deleting only the parent, the unsent child can still create its session", () => {
  parentWithUnsentChild();
  try {
    // "Delete only this" on the parent: K-brain deletes it and the alias goes away
    // (deleteKBrainHistory without mutation sync, or the sync's delete event).
    mapping.clearKBrainSessionId("local-parent");
    // The child's first message builds its create request from the relation.
    assert.doesNotThrow(
      () => childSessions.kbrainChildSessionParams("local-draft"),
      "a deleted parent must not leave the draft permanently unable to send",
    );
  } finally {
    relations.clearChildConversation("local-draft");
  }
});

test("a nested row whose parent is not listed shows the mark and the title hint", async () => {
  const { SidebarProvider } = env.loadModule("@liveagent/ui/components/ui/sidebar.tsx");
  const { HistoryRow } = env.loadModule("@liveagent/ui/components/chat/ChatHistorySidebarRows.tsx");
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let setMissing;
  function Harness() {
    const [parentMissing, update] = React.useState(true);
    setMissing = update;
    return React.createElement(HistoryRow, {
      item: { id: "one", title: "Conversation", cwd: "/repo/a", createdAt: 1, updatedAt: 1 },
      isActive: false, isBusy: false, isRunning: false, isDeleteDisabled: false,
      isSelectionMode: false, isInteractionDisabled: false, isMobileMenuLayout: false,
      isPendingDelete: false, menuOpen: false, menuSide: "right",
      onMenuOpenChange() {}, onSetPendingDelete() {}, onSelectConversation() {},
      onSelectForBulk() {}, onMoveToWorkspace() {}, onDeleteConversation() {},
      isRenaming: false, renameDraft: "",
      onStartRenaming() {}, onRenameDraftChange() {}, onCommitRename() {}, onCancelRename() {},
      onSetPinned() {}, onEnterSelectionMode() {}, moveWorkspaces: [],
      depth: 1, parentMissing,
    });
  }
  act(() => root.render(React.createElement(SidebarProvider, null, React.createElement(Harness))));
  try {
    const mark = container.querySelector("[data-sidebar-parent-missing]");
    assert.ok(mark, "the mark renders");
    assert.equal(mark.getAttribute("aria-label"), "chat.childSessions.parentMissing");
    // A raw newline is not valid inside a CSS attribute selector; compare the attribute.
    const titles = [...container.querySelectorAll("button[title]")].map((b) => b.getAttribute("title"));
    assert.ok(titles.includes("Conversation\nchat.childSessions.parentMissingTitle"), titles.join(" | "));
    // jsdom serializes calc() terms in its own order; compare the parsed value.
    const row = container.querySelector('[data-conversation-id="one"]');
    assert.match(row.style.paddingLeft, /^calc\((0\.25rem \+ 12px|12px \+ 0\.25rem)\)$/);
    await act(async () => setMissing(false));
    assert.equal(container.querySelector("[data-sidebar-parent-missing]"), null);
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
