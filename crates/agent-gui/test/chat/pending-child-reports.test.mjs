// Reports a parent's model has not seen yet (summary pending_child_reports) and the hold
// (child_reports_held): read from K-brain's summary, kept fresh through authoritative sidebar
// updates, shown at the end of the parent's own pane and gone once K-brain clears them. A
// delegated task whose report went out shows "Reported" on its StartSession card.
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

const loader = createTsModuleLoader();
const { summaryForSession } = loader.loadModule("src/lib/kbrain/history.ts");
const { mergeSidebarConversation } = loader.loadModule("@liveagent/ui/lib/sidebar/reconcile.ts");

const session = (extra = {}) => ({
  id: "kb-parent",
  title: "Refactor",
  model: { provider: "p", model: "m" },
  created_at: "2026-12-01T10:00:00Z",
  updated_at: "2026-12-01T10:00:00Z",
  message_count: 2,
  last_seq: 1,
  ...extra,
});

test("a summary carries pending reports and the hold; without them both keys clear", () => {
  const withReports = summaryForSession(
    session({
      pending_child_reports: [
        { session_id: "kb-a", title: "Docs", state: "completed" },
        { session_id: "", title: "broken", state: "failed" },
      ],
      child_reports_held: true,
    }),
    "parent",
  );
  assert.deepEqual(withReports.pendingChildReports, [{ sessionId: "kb-a", title: "Docs", state: "completed" }]);
  assert.equal(withReports.childReportsHeld, true);
  // An older backend (no child_reports) or a cleared queue: the keys are there, empty.
  const cleared = summaryForSession(session(), "parent");
  assert.ok("pendingChildReports" in cleared && "childReportsHeld" in cleared);
  assert.equal(cleared.pendingChildReports, undefined);
  assert.equal(cleared.childReportsHeld, undefined);
});

test("delegation.state reported reads as reported; unknown values stay interrupted", () => {
  const state = (value) =>
    summaryForSession(
      session({
        delegation: { initiation: "instructed", state: value, parent_run_id: "r", client_request_id: "c" },
      }),
      "child",
    ).delegationState;
  assert.equal(state("reported"), "reported");
  assert.equal(state("finished"), "finished");
  assert.equal(state("running"), "running");
  assert.equal(state("something_new"), "interrupted");
});

test("an authoritative update replaces changed or cleared reports and keeps equal rows", () => {
  const base = summaryForSession(
    session({ pending_child_reports: [{ session_id: "kb-a", title: "Docs", state: "completed" }] }),
    "parent",
  );
  const same = summaryForSession(
    session({ pending_child_reports: [{ session_id: "kb-a", title: "Docs", state: "completed" }] }),
    "parent",
  );
  assert.equal(mergeSidebarConversation(base, same, { authoritative: true }), base);
  const changed = summaryForSession(
    session({ pending_child_reports: [{ session_id: "kb-a", title: "Docs", state: "failed" }] }),
    "parent",
  );
  assert.equal(mergeSidebarConversation(base, changed, { authoritative: true }).pendingChildReports[0].state, "failed");
  const cleared = mergeSidebarConversation(base, summaryForSession(session(), "parent"), {
    authoritative: true,
  });
  assert.equal(cleared.pendingChildReports, undefined);
  const held = mergeSidebarConversation(base, summaryForSession(session({ child_reports_held: true }), "parent"), {
    authoritative: true,
  });
  assert.equal(held.childReportsHeld, true);
  // A desktop summary always carries the keys, so a non-authoritative merge clears too.
  assert.equal(mergeSidebarConversation(base, summaryForSession(session(), "parent")).pendingChildReports, undefined);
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
const { PendingChildReports } = env.loadModule("@liveagent/ui/components/chat/PendingChildReports.tsx");
const { StartSessionToolCard } = env.loadModule(
  "@liveagent/ui/components/chat/assistant-bubble/StartSessionToolCard.tsx",
);

const parentRow = (extra = {}) => ({
  id: "parent",
  title: "Refactor",
  sessionId: "kb-parent",
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
const childRow = (extra = {}) => ({
  id: "child",
  title: "Docs",
  sessionId: "kb-a",
  parentId: "parent",
  origin: "model",
  createdAt: 1,
  updatedAt: 1,
  ...extra,
});
const pending = [{ sessionId: "kb-a", title: "Docs", state: "completed" }];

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
      items: state.items,
      running: state.running ?? new Set(),
      approvals: new Set(),
      open: (id) => opened.push(id),
    });
    return React.createElement(
      React.Fragment,
      null,
      React.createElement(PendingChildReports, { conversationId: state.paneId ?? "parent" }),
      state.card
        ? React.createElement(StartSessionToolCard, { item: state.card, isRunning: false })
        : null,
    );
  }
  act(() => root.render(React.createElement(Harness)));
  return {
    container,
    opened,
    pending: () => container.querySelector("[data-pending-child-reports]"),
    async set(next) {
      await act(async () => setState((current) => ({ ...current, ...next })));
    },
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

test("pending reports show at the end of the parent with the next-message line, then go", async () => {
  const view = mount({ items: [parentRow({ pendingChildReports: pending }), childRow()] });
  try {
    const block = view.pending();
    assert.ok(block);
    assert.equal(block.querySelectorAll("[data-child-report]").length, 1);
    assert.match(block.textContent, /chat\.childSessions\.reports\.nextMessage/);
    assert.equal(block.querySelector("[data-child-reports-held]"), null);
    await act(async () => block.querySelector("[data-child-report-open]").click());
    assert.deepEqual(view.opened, ["child"]);
    // K-brain took the reports (the model saw them): the summary clears them.
    await view.set({ items: [parentRow(), childRow()] });
    assert.equal(view.pending(), null);
  } finally {
    await view.cleanup();
  }
});

test("the hold adds the pause line, alone or with reports, and clears with K-brain's flag", async () => {
  const view = mount({ items: [parentRow({ pendingChildReports: pending, childReportsHeld: true }), childRow()] });
  try {
    assert.ok(view.pending().querySelector("[data-child-reports-held]"));
    assert.equal(view.pending().querySelectorAll("[data-child-report]").length, 1);
    await view.set({ items: [parentRow({ childReportsHeld: true }), childRow()] });
    assert.ok(view.pending().querySelector("[data-child-reports-held]"));
    assert.equal(view.pending().querySelectorAll("[data-child-report]").length, 0);
    // The user sent a message: K-brain clears the hold.
    await view.set({ items: [parentRow(), childRow()] });
    assert.equal(view.pending(), null);
  } finally {
    await view.cleanup();
  }
});

test("a split pane shows its own conversation's reports, not the focused one's", async () => {
  const other = { id: "other", title: "Other", sessionId: "kb-other", createdAt: 1, updatedAt: 1 };
  const view = mount({
    currentId: "other",
    paneId: "parent",
    items: [parentRow({ pendingChildReports: pending }), childRow(), other],
  });
  try {
    assert.ok(view.pending());
    await view.set({ paneId: "other" });
    assert.equal(view.pending(), null);
    // A pane whose conversation is not listed (deleted, another page) shows nothing.
    await view.set({ paneId: "missing" });
    assert.equal(view.pending(), null);
  } finally {
    await view.cleanup();
  }
});

test("a delegated task whose report went out shows Reported; a new run of it shows Running", async () => {
  const card = {
    toolCall: { type: "toolCall", id: "call-1", name: "StartSession", arguments: { title: "Docs" } },
    toolResult: {
      toolCallId: "call-1",
      toolName: "StartSession",
      isError: false,
      content: [
        {
          type: "text",
          text: JSON.stringify({ session_id: "kb-a", title: "Docs", status: "started", client_request_id: "child-kb-a-task", run_id: "r1" }),
        },
      ],
    },
  };
  const view = mount({ items: [parentRow(), childRow({ delegationState: "reported" })], card });
  const state = () => view.container.querySelector("[data-start-session-card]").getAttribute("data-start-session-state");
  try {
    assert.equal(state(), "reported");
    await view.set({ items: [parentRow(), childRow({ delegationState: "reported", activeRun: { clientRequestId: "u-2" } })] });
    assert.equal(state(), "running");
    await view.set({ items: [parentRow(), childRow({ delegationState: "finished" })] });
    assert.equal(state(), "finished");
  } finally {
    await view.cleanup();
  }
});

test("past five pending reports the panel folds the rest behind a toggle", async () => {
  const many = Array.from({ length: 8 }, (_, index) => ({
    sessionId: `kb-${index}`,
    title: `Task ${index}`,
    state: "completed",
  }));
  const view = mount({ items: [parentRow({ pendingChildReports: many })] });
  try {
    const rows = () => view.pending().querySelectorAll("[data-child-report]").length;
    const toggle = () => view.pending().querySelector("[data-child-reports-more]");
    assert.equal(rows(), 5);
    assert.equal(toggle().getAttribute("aria-expanded"), "false");
    await act(async () => toggle().click());
    assert.equal(rows(), 8);
    assert.equal(toggle().getAttribute("aria-expanded"), "true");
    // Five or fewer: no toggle.
    await view.set({ items: [parentRow({ pendingChildReports: many.slice(0, 5) })] });
    assert.equal(rows(), 5);
    assert.equal(toggle(), null);
  } finally {
    await view.cleanup();
  }
});

test("while the parent's turn runs the line says the run takes the reports, not the next message", async () => {
  const view = mount({ items: [parentRow({ pendingChildReports: pending }), childRow()], running: new Set(["parent"]) });
  try {
    assert.match(view.pending().textContent, /chat\.childSessions\.reports\.duringRun/);
    assert.doesNotMatch(view.pending().textContent, /reports\.nextMessage/);
    // K-brain's own active_run counts too (a run another client started).
    await view.set({
      running: new Set(),
      items: [parentRow({ pendingChildReports: pending, activeRun: { clientRequestId: "c" } }), childRow()],
    });
    assert.match(view.pending().textContent, /chat\.childSessions\.reports\.duringRun/);
    await view.set({ items: [parentRow({ pendingChildReports: pending }), childRow()] });
    assert.match(view.pending().textContent, /chat\.childSessions\.reports\.nextMessage/);
  } finally {
    await view.cleanup();
  }
});

test("report titles lose bidi embedding, override and isolate controls", () => {
  const { readChildReportRefs } = loader.loadModule("@liveagent/ui/lib/chat/childReports.ts");
  const [ref] = readChildReportRefs([
    { session_id: "kb-a", title: " \u202Etxt.exe\u202C Docs \u2066x\u2069\u202A\u202B\u202D\u2067\u2068 ", state: "completed" },
  ]);
  assert.equal(ref.title, "txt.exe Docs x");
});

test("a backend summary without reports clears them; a local partial row keeps them", () => {
  const row = { ...parentRow(), pendingChildReports: pending, childReportsHeld: true };
  const summary = parentRow({ updatedAt: 2 });
  const cleared = mergeSidebarConversation(row, summary);
  assert.equal("pendingChildReports" in cleared, false);
  assert.equal("childReportsHeld" in cleared, false);
  // A title job or pending draft (upsertLocal) knows nothing about reports.
  const kept = mergeSidebarConversation(row, { ...summary, title: "Renamed" }, { partial: true });
  assert.deepEqual(kept.pendingChildReports, pending);
  assert.equal(kept.childReportsHeld, true);
});
