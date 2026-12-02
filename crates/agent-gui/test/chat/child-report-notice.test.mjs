// The background message K-brain writes into a parent when child sessions report back: only
// K-brain's child_reports field marks it (never the text), it renders one line per child with
// its state and an "Open" button, a deleted child keeps its line without the button, and a
// notice without the refs keeps the plain notice style.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { convertMessages } = loader.loadModule("src/lib/kbrain/history.ts");
const conversationState = loader.loadModule("src/lib/chat/conversation/conversationState.ts");

const reportText =
  'Child session reports:\n\n[1] "Find typos" (id kb-child) — completed\nTwo typos fixed.\n\nUse ReadConversation with the id to read a child session in full.';
const refs = [
  { session_id: "kb-child", title: "Find typos", state: "completed" },
  { session_id: "kb-gone", title: "Old task", state: "failed" },
];

test("only a background message with K-brain's child_reports carries the refs", () => {
  const messages = convertMessages([
    { id: "n1", role: "user", origin: "background", child_reports: refs, content: [{ type: "text", text: reportText }] },
    // Same text without the field: a plain notice, not a report.
    { id: "n2", role: "user", origin: "background", content: [{ type: "text", text: reportText }] },
    // A user message cannot claim reports, whatever it carries.
    { id: "u3", role: "user", child_reports: refs, content: [{ type: "text", text: reportText }] },
    // Malformed refs are dropped; nothing valid means no marker.
    { id: "n4", role: "user", origin: "background", child_reports: [{ title: "no id" }, "x"], content: [{ type: "text", text: "notice" }] },
  ]);
  assert.deepEqual(messages[0].liveAgentChildReports, [
    { sessionId: "kb-child", title: "Find typos", state: "completed" },
    { sessionId: "kb-gone", title: "Old task", state: "failed" },
  ]);
  assert.equal(messages[0].liveAgentBackgroundNotice, true);
  assert.equal(messages[1].liveAgentChildReports, undefined);
  assert.equal(messages[2].liveAgentChildReports, undefined);
  assert.equal(messages[2].liveAgentBackgroundNotice, undefined);
  assert.equal(messages[3].liveAgentChildReports, undefined);
});

test("the transcript item of a report notice carries the refs; other user items do not", () => {
  const state = conversationState.appendMessagesToConversation(
    conversationState.createConversationStateFromContext({ messages: [] }),
    convertMessages([
      { id: "u1", role: "user", content: [{ type: "text", text: "start two children" }] },
      { id: "a1", role: "assistant", content: [{ type: "text", text: "started" }], provider: "p", model: "m" },
      { id: "n1", role: "user", origin: "background", child_reports: refs, content: [{ type: "text", text: reportText }] },
    ]),
  );
  const users = state.transcript.items.filter((item) => item.kind === "user");
  assert.equal(users[0].childReports, undefined);
  assert.equal(users[1].backgroundNotice, true);
  assert.deepEqual(
    users[1].childReports.map((ref) => ref.sessionId),
    ["kb-child", "kb-gone"],
  );
});

test("the WebUI's final projection keeps a report notice's refs", () => {
  const { buildGatewayFinalProjectionEntries } = loader.loadModule(
    "src/pages/chat/gateway/chatRuntimeSnapshot.ts",
  );
  const childReports = [{ sessionId: "kb-child", title: "Find typos", state: "completed" }];
  const user = (id, extra = {}) => ({ kind: "user", text: "go", attachments: [], messageRef: { messageId: id }, ...extra });
  const assistant = (text) => ({ kind: "assistant", rounds: [{ round: 1, blocks: [{ kind: "text", text }] }] });
  const state = {
    transcript: {
      items: [
        user("u1"),
        assistant("started"),
        user("n1", { text: reportText, backgroundNotice: true, childReports }),
        user("n2", { text: "[wait w1 done] ok", backgroundNotice: true }),
        assistant("summary"),
      ],
    },
  };
  const entries = buildGatewayFinalProjectionEntries({ state, userMessage: { role: "user", id: "u1", content: "go" }, runId: "r1" });
  const notices = entries.filter((entry) => entry.kind === "user" && entry.backgroundNotice);
  assert.deepEqual(notices[0].childReports, childReports);
  assert.equal("childReports" in notices[1], false);
});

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
const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": icon,
    "../IconSet": icon,
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
    "../../i18n/index": { useLocale: () => ({ t: (key) => key }) },
  },
});
const { React, act, createRoot } = env;
ReactForIcons = React;
const activity = env.loadModule("@liveagent/ui/lib/chat/childSessionActivity.ts");
const { BackgroundNoticeMessage } = env.loadModule(
  "@liveagent/ui/components/chat/BackgroundNoticeMessage.tsx",
);

const parent = { id: "parent", title: "Refactor", sessionId: "kb-parent", createdAt: 1, updatedAt: 1 };
const child = {
  id: "child",
  title: "Find typos (renamed)",
  sessionId: "kb-child",
  parentId: "parent",
  origin: "model",
  createdAt: 1,
  updatedAt: 1,
};
const childRefs = [
  { sessionId: "kb-child", title: "Find typos", state: "completed" },
  { sessionId: "kb-gone", title: "Old task", state: "failed" },
  { sessionId: "kb-new", title: "", state: "timed_out" },
];

function mount(props) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const opened = [];
  function Harness() {
    activity.usePublishChildSessionActivity({
      currentId: "parent",
      items: [parent, child],
      running: new Set(),
      approvals: new Set(),
      open: (id) => opened.push(id),
    });
    return React.createElement(BackgroundNoticeMessage, props);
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

test("a report notice lists each child with its state and opens it", async () => {
  const view = mount({ text: reportText, childReports: childRefs });
  try {
    const notice = view.container.querySelector("[data-child-reports-notice]");
    assert.ok(notice, "the report style is used");
    assert.ok(notice.hasAttribute("data-background-notice"));
    const rows = [...notice.querySelectorAll("[data-child-report]")];
    assert.deepEqual(
      rows.map((row) => [row.getAttribute("data-child-report"), row.getAttribute("data-child-report-state")]),
      [
        ["kb-child", "completed"],
        ["kb-gone", "failed"],
        // An unknown state reads as a neutral "ended".
        ["kb-new", "ended"],
      ],
    );
    // The listed child shows its current title and opens its own conversation.
    assert.match(rows[0].textContent, /Find typos \(renamed\)/);
    assert.match(rows[0].textContent, /chat\.childSessions\.reports\.state\.completed/);
    await act(async () => rows[0].querySelector("[data-child-report-open]").click());
    assert.deepEqual(view.opened, ["child"]);
    // A deleted child (not listed, no mapping) keeps its line from the report, without a button.
    assert.match(rows[1].textContent, /Old task/);
    assert.equal(rows[1].querySelector("[data-child-report-open]"), null);
    assert.ok(rows[1].querySelector("[data-child-report-missing]"));
    // No title anywhere: the untitled label.
    assert.match(rows[2].textContent, /chat\.childSessions\.reports\.untitled/);
    // The report text stays folded until asked for.
    assert.doesNotMatch(notice.textContent, /Two typos fixed/);
    const toggle = notice.querySelector("button[aria-expanded]");
    await act(async () => toggle.click());
    assert.match(notice.textContent, /Two typos fixed/);
  } finally {
    await view.cleanup();
  }
});

test("a notice without child reports keeps the plain notice style", async () => {
  for (const childReports of [undefined, []]) {
    const view = mount({ text: reportText, childReports });
    try {
      assert.equal(view.container.querySelector("[data-child-reports-notice]"), null);
      assert.ok(view.container.querySelector("[data-background-notice]"));
      assert.match(view.container.textContent, /chat\.backgroundNotice/);
    } finally {
      await view.cleanup();
    }
  }
});
