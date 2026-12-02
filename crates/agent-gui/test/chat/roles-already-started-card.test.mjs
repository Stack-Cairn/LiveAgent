// K-brain answers a retried StartSession call with a role (same tool call id in the same
// turn) with status "already_started" and no run_id
// (docs/liveagent-backend.md, internal/backend/role_dispatch.go:302). The child session exists
// and may be running; the card must show it like a started child, not as "not started" with
// the raw JSON result.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

let ReactForIcons;
const icon = () =>
  new Proxy(
    {},
    {
      get: () =>
        function Icon(props) {
          const { className: _className, ...rest } = props ?? {};
          return ReactForIcons.createElement("svg", rest);
        },
    },
  );
const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": icon(),
    "../IconSet": icon(),
    "../../IconSet": icon(),
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
    "../../i18n/index": { useLocale: () => ({ t: (key) => key }) },
  },
});
const { React, act, createRoot } = env;
ReactForIcons = React;
const activity = env.loadModule("@liveagent/ui/lib/chat/childSessionActivity.ts");
const { parseStartSessionResult } = env.loadModule("@liveagent/ui/lib/chat/startSession.ts");
const { StartSessionToolCard } = env.loadModule(
  "@liveagent/ui/components/chat/assistant-bubble/StartSessionToolCard.tsx",
);

const parent = { id: "parent", title: "Plan", sessionId: "kb-parent", createdAt: 1, updatedAt: 1 };
const child = {
  id: "child",
  title: "Review the diff",
  sessionId: "kb-child",
  parentId: "parent",
  origin: "model",
  createdAt: 1,
  updatedAt: 1,
};

// K-brain's startSessionResult for the retried call: no run_id.
const alreadyStartedText = JSON.stringify({
  session_id: "kb-child",
  title: "Review the diff",
  status: "already_started",
  client_request_id: "child-kb-child-task",
  role: { id: "preset-reviewer", name: "Reviewer", avatar: { glyph: "R", color: "red" }, access: "readonly" },
});

test("an already_started StartSession result is read as the started child", () => {
  const parsed = parseStartSessionResult(alreadyStartedText);
  assert.ok(parsed, "already_started names an existing child session");
  assert.equal(parsed.sessionId, "kb-child");
  assert.equal(parsed.role?.id, "preset-reviewer");
});

test("the card of an already_started result follows the running child and opens it", async () => {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const opened = [];
  function Harness() {
    activity.usePublishChildSessionActivity({
      currentId: "parent",
      items: [parent, child],
      running: new Set(["child"]),
      approvals: new Set(),
      open: (id) => opened.push(id),
    });
    return React.createElement(StartSessionToolCard, {
      item: {
        toolCall: {
          type: "toolCall",
          id: "call-1",
          name: "StartSession",
          arguments: { title: "Review the diff", role: "preset-reviewer" },
        },
        toolResult: {
          toolCallId: "call-1",
          toolName: "StartSession",
          content: [{ type: "text", text: alreadyStartedText }],
          isError: false,
        },
      },
      isRunning: false,
    });
  }
  try {
    await act(async () => root.render(React.createElement(Harness)));
    const card = container.querySelector("[data-start-session-card]");
    assert.equal(card.dataset.startSessionState, "running", "the child is running");
    assert.equal(
      container.querySelector("[data-start-session-result]"),
      null,
      "the raw JSON result is not shown as if the call had failed",
    );
    assert.ok(container.querySelector("[data-start-session-open]"), "the child can be opened");
  } finally {
    await act(async () => root.unmount());
    container.remove();
  }
});
