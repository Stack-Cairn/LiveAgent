// The child-session display state:
// 1. The delegated task in a conversation pane that is not the focused one resolves its parent
//    from its own pane's conversation, not the focused pane's.
// 2. The StartSession card follows K-brain's summary: a child with active_run is running (or
//    waiting on the user) even when this desktop does not follow that run yet, and a delegation
//    "interrupted" (not running AND not a normal completion) is not shown as finished.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  key: (index) => [...storage.keys()][index] ?? null,
  get length() {
    return storage.size;
  },
};

let ReactForIcons;
const icon = new Proxy(
  {},
  {
    get: () =>
      function Icon(props) {
        const { className: _className, ...rest } = props ?? {};
        return ReactForIcons.createElement("svg", rest);
      },
  },
);
const stub = (name) => ({
  [name]: (props) => ReactForIcons.createElement("div", { "data-stub": name }, props?.text ?? ""),
});
const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": icon,
    "../IconSet": icon,
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
    "../../i18n/index": { useLocale: () => ({ t: (key) => key }) },
    "@liveagent/ui/components/chat/EditableUserMessageBubble": stub("EditableUserMessageBubble"),
    "@liveagent/ui/components/chat/UserMessageBubbleBody": stub("UserMessageBubbleBody"),
    "@liveagent/ui/components/chat/BackgroundNoticeMessage": stub("BackgroundNoticeMessage"),
    "../../../agent-ui-adapters/composerImagePreview": { loadComposerUploadedImagePreview: () => null },
    "./RowActions": stub("UserRowFooter"),
  },
});
const { React, act, createRoot } = env;
ReactForIcons = React;
const activity = env.loadModule("@liveagent/ui/lib/chat/childSessionActivity.ts");
const { UserMessageRow } = env.loadModule("src/pages/chat/transcript/UserMessageRow.tsx");
const { StartSessionToolCard } = env.loadModule(
  "@liveagent/ui/components/chat/assistant-bubble/StartSessionToolCard.tsx",
);

const base = { createdAt: 1, updatedAt: 1 };
const parent = { ...base, id: "parent", title: "Refactor", sessionId: "kb-parent" };
const child = { ...base, id: "child", title: "Find typos", sessionId: "kb-child", parentId: "parent", origin: "model" };
const other = { ...base, id: "other", title: "Unrelated", sessionId: "kb-other" };

function mount(publish, render) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const opened = [];
  function Harness() {
    activity.usePublishChildSessionActivity({
      running: new Set(),
      approvals: new Set(),
      open: (id) => opened.push(id),
      ...publish,
    });
    return render();
  }
  act(() => root.render(React.createElement(Harness)));
  return {
    container,
    opened,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

test("split pane: the delegated task of the child shown in a second pane links to ITS parent", async () => {
  // Focused pane: "other"; the second pane renders the child's transcript.
  const row = {
    item: { key: "u1", text: "Find the typos in README.md", delegatedTask: true, isFromCompactedSegment: false },
  };
  const view = mount({ currentId: "other", items: [parent, child, other] }, () =>
    React.createElement(UserMessageRow, {
      row,
      // TranscriptList passes its pane's conversation.
      conversationId: "child",
      isEditing: false,
      loadCommitDetails: async () => null,
      onStartEdit() {},
      onCancelEdit() {},
      onResendFromEdit() {},
    }),
  );
  try {
    assert.ok(view.container.querySelector("[data-delegated-task]"), "the task block renders");
    const link = view.container.querySelector("[data-delegated-open-parent]");
    assert.ok(link, "the child's own parent link is missing: resolved from the focused pane");
    await act(async () => link.click());
    assert.deepEqual(view.opened, ["parent"]);
  } finally {
    await view.cleanup();
  }
});

const started = {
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

function childSummary(session) {
  const loader = createTsModuleLoader();
  const { summaryForSession } = loader.loadModule("src/lib/kbrain/history.ts");
  return summaryForSession(
    {
      id: "kb-child",
      title: "Find typos",
      model: { provider: "p", model: "m" },
      created_at: "2026-12-01T00:00:00Z",
      updated_at: "2026-12-01T00:00:01Z",
      origin: "model",
      depth: 1,
      ...session,
    },
    "child",
  );
}

async function cardState(item) {
  const view = mount({ currentId: "parent", items: [parent, item] }, () =>
    React.createElement(StartSessionToolCard, { item: { toolCall: call, toolResult: started }, isRunning: false }),
  );
  try {
    return view.container.querySelector("[data-start-session-card]").dataset.startSessionState;
  } finally {
    await view.cleanup();
  }
}

test("card: a child K-brain reports running (active_run) is not shown as finished", async () => {
  const item = childSummary({
    active_run: { run_id: "run-c", client_request_id: "child-kb-child-task", awaiting_user: true },
    delegation: {
      initiation: "suggested",
      state: "running",
      parent_run_id: "run-1",
      client_request_id: "child-kb-child-task",
    },
  });
  const state = await cardState(item);
  assert.notEqual(state, "finished", "K-brain says the child's task runs (and waits on the user)");
});

test("card: an interrupted delegation is not shown as a normal finish", async () => {
  const item = childSummary({
    delegation: {
      initiation: "instructed",
      state: "interrupted",
      parent_run_id: "run-1",
      client_request_id: "child-kb-child-task",
    },
  });
  const state = await cardState(item);
  assert.notEqual(state, "finished", "interrupted = the backend died mid-task, not 'Finished'");
});
