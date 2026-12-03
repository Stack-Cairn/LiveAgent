// Roles on screen (K-brain agent_roles): a user message shows a named role as a chip; the
// StartSession suggestion card shows the role K-brain put in its detail; the child session card
// shows the role from the tool result or the child's summary and never from the model's
// arguments. The WebUI reads the detail's role from the synced mark only.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

let ReactForIcons;
const Icon = (props) => {
  const { className: _className, ...rest } = props ?? {};
  return ReactForIcons.createElement("svg", rest);
};
const icons = new Proxy(
  {},
  { get: (_target, name) => (String(name).endsWith("_SVG_MARKUP") ? "<svg></svg>" : Icon) },
);
const locale = { locale: "en-US", t: (key) => key };
const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": icons,
    "../IconSet": icons,
    "@liveagent/ui/i18n/index": { useLocale: () => locale },
    "../../i18n/index": { useLocale: () => locale },
  },
});
const { React, act, createRoot } = env;
ReactForIcons = React;
const { UserMessageContent } = env.loadModule("@liveagent/ui/lib/chat/userMessageContent.tsx");
const { ToolApprovalBar } = env.loadModule("@liveagent/ui/components/chat/ToolApprovalBar.tsx");
const { StartSessionToolCard } = env.loadModule(
  "@liveagent/ui/components/chat/assistant-bubble/StartSessionToolCard.tsx",
);
const activity = env.loadModule("@liveagent/ui/lib/chat/childSessionActivity.ts");
const { pendingToolApprovalFromToolCall, TOOL_APPROVAL_PENDING_ARG, TOOL_APPROVAL_START_SESSION_ARG } =
  env.loadModule("@liveagent/ui/lib/chat/toolApprovalArgs.ts");
const store = env.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");

function render(element) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => root.render(element));
  return {
    container,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

const role = { id: "backend", name: "Backend lead", avatar: { glyph: "B", color: "teal" } };

test("a user message shows a named role as a chip with the current avatar", async () => {
  store.publishComposerRoles({
    supported: true,
    roles: [{ ...role, description: "", prompt: "", enabled: true }],
    canChoose: () => false,
    mentionable: true,
  });
  const view = render(
    React.createElement(UserMessageContent, {
      text: "ask [role: Backend lead](role:backend) to check",
      pastedTextFiles: [],
      // The message's record of the roles it named.
      namedRoleIds: ["backend"],
    }),
  );
  try {
    const chip = view.container.querySelector('[data-role-mention="backend"]');
    assert.ok(chip);
    assert.match(chip.textContent, /@Backend lead/);
    assert.equal(chip.querySelector("[data-role-avatar]")?.dataset.roleAvatar, "teal");
    assert.doesNotMatch(view.container.textContent, /role:backend/);
  } finally {
    await view.cleanup();
  }
});

test("the suggestion card shows the role from K-brain's detail", async () => {
  const detail = {
    kind: "start_session",
    title: "Check the API",
    brief: "Read the handlers.",
    role: { ...role, access: "readonly" },
  };
  const view = render(
    React.createElement(ToolApprovalBar, {
      pending: [{ toolCallId: "c1", toolName: "StartSession", detail }],
      onDecide: async () => ({ ok: true }),
      onDecideAll: async () => {},
    }),
  );
  try {
    const line = view.container.querySelector('[data-start-session-role="backend"]');
    assert.ok(line);
    assert.match(line.textContent, /Backend lead/);
    assert.match(line.textContent, /roles\.composer\.readonly/);
  } finally {
    await view.cleanup();
  }
});

test("the WebUI takes the role from the synced mark, not from the model's arguments", () => {
  const fromMark = pendingToolApprovalFromToolCall({
    id: "c1",
    name: "StartSession",
    arguments: {
      [TOOL_APPROVAL_PENDING_ARG]: true,
      [TOOL_APPROVAL_START_SESSION_ARG]: { kind: "start_session", title: "t", brief: "b", role },
      role: "someone-else",
    },
  });
  assert.equal(fromMark.detail.role.id, "backend");
  assert.equal(fromMark.detail.role.avatar.color, "teal");
  const generic = pendingToolApprovalFromToolCall({
    id: "c2",
    name: "StartSession",
    arguments: { [TOOL_APPROVAL_PENDING_ARG]: true, title: "t", role: "backend" },
  });
  assert.equal(generic.detail, undefined);
});

function mountCard(result, items) {
  function Harness() {
    activity.usePublishChildSessionActivity({
      currentId: "parent",
      items,
      running: new Set(),
      approvals: new Set(),
    });
    return React.createElement(StartSessionToolCard, {
      item: {
        toolCall: {
          type: "toolCall",
          id: "call-1",
          name: "StartSession",
          arguments: { title: "Check", role: "made-up" },
        },
        toolResult: result,
      },
      isRunning: false,
    });
  }
  return render(React.createElement(Harness));
}

const resultWith = (extra) => ({
  toolCallId: "call-1",
  toolName: "StartSession",
  isError: false,
  content: [
    {
      type: "text",
      text: JSON.stringify({
        session_id: "kb-child",
        title: "Check",
        status: "started",
        client_request_id: "req",
        run_id: "run",
        ...extra,
      }),
    },
  ],
});

test("the child session card shows the role from the result or the child's summary", async () => {
  const parent = { id: "parent", title: "P", createdAt: 1, updatedAt: 1 };
  const child = { id: "child", title: "Check", sessionId: "kb-child", parentId: "parent", createdAt: 1, updatedAt: 1 };
  const fromResult = mountCard(resultWith({ role }), [parent, child]);
  try {
    assert.match(
      fromResult.container.querySelector("[data-start-session-role]").textContent,
      /Backend lead/,
    );
  } finally {
    await fromResult.cleanup();
  }
  const fromSummary = mountCard(resultWith({}), [parent, { ...child, role }]);
  try {
    assert.equal(
      fromSummary.container.querySelector("[data-start-session-role]")?.dataset.startSessionRole,
      "backend",
    );
  } finally {
    await fromSummary.cleanup();
  }
  const none = mountCard(resultWith({}), [parent, child]);
  try {
    assert.equal(none.container.querySelector("[data-start-session-role]"), null);
  } finally {
    await none.cleanup();
  }
});

test.after(() => env.cleanup());
