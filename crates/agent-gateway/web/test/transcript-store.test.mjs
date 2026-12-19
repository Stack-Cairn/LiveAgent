import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader({
  rootDir: fileURLToPath(new URL("../", import.meta.url)),
});

const { createTranscriptStore } = loader.loadModule(
  "src/lib/chat/transcript/transcriptStore.ts",
);
const {
  clearLiveTrajectory,
  liveTrajectoryEvents,
  liveTrajectoryRefreshRevision,
} = loader.loadModule("src/lib/trajectory/liveTrajectory.ts");

function runStarted(runId, seq, extra = {}) {
  return { type: "run_started", conversation_id: "conv-1", run_id: runId, seq, ...extra };
}

function runFinished(runId, seq, status = "completed", extra = {}) {
  return { type: "run_finished", conversation_id: "conv-1", run_id: runId, seq, status, ...extra };
}

function token(runId, seq, text) {
  return { type: "token", conversation_id: "conv-1", run_id: runId, seq, text };
}

function runContentSnapshot(runId, seq, revision, entries, extra = {}) {
  return {
    type: "run_content_snapshot",
    conversation_id: "conv-1",
    run_id: runId,
    seq,
    revision,
    entries_json: JSON.stringify(entries),
    content_complete: true,
    ...extra,
  };
}

function userMessage(runId, seq, message, extra = {}) {
  return { type: "user_message", conversation_id: "conv-1", run_id: runId, seq, message, ...extra };
}

function foldedRows(snapshot) {
  return snapshot.liveStartIndex >= 0
    ? snapshot.rows.slice(0, snapshot.liveStartIndex)
    : snapshot.rows;
}

function liveRows(snapshot) {
  return snapshot.liveStartIndex >= 0 ? snapshot.rows.slice(snapshot.liveStartIndex) : [];
}

function allRows(snapshot) {
  return snapshot.rows;
}

// A failed round's error is round meta (rendered as the turn's error row), not reply
// text; it reads after the round's text.
function rowText(row) {
  if (row.kind === "assistant") {
    return row.rounds
      .map((round) =>
        [
          round.blocks.flatMap((block) => (block.kind === "text" ? [block.text] : [])).join(""),
          round.meta?.errorMessage ?? "",
        ]
          .filter(Boolean)
          .join("\n"),
      )
      .join("\n");
  }
  return row.text ?? "";
}

function assertUniqueKeys(snapshot) {
  const keys = allRows(snapshot).map((row) => row.key);
  assert.equal(new Set(keys).size, keys.length, `duplicate keys: ${keys.join(", ")}`);
  assert.equal(
    keys.some((key) => key.includes("#")),
    false,
    `keys needed a collision suffix: ${keys.join(", ")}`,
  );
}

function messageRef(messageId, messageIndex = 0) {
  return {
    segmentIndex: 0,
    messageIndex,
    segmentId: "segment-1",
    messageId,
    role: "user",
    contentHash: `hash-${messageId}`,
  };
}

test("trajectory replay bypasses the transcript cursor and deduplicates itself", () => {
  clearLiveTrajectory("conv-1");
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 10));
  const event = {
    type: "trajectory",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 5,
    event: { k: "step_start", t: 1, s: 1, at: 100 },
  };
  store.applyEvent(event);
  store.applyEvent({ ...event, event: { ...event.event } });
  assert.equal(liveTrajectoryEvents("conv-1").length, 1);
});

test("only a rebased event accepted by the seq gate clears live trajectory", () => {
  clearLiveTrajectory("conv-1");
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 10));
  store.applyEvent({
    type: "trajectory",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 5,
    event: { k: "user", t: 1, at: 100 },
  });
  const before = liveTrajectoryRefreshRevision("conv-1");

  store.applyEvent({ type: "rebased", conversation_id: "conv-1", seq: 5 });
  assert.equal(liveTrajectoryEvents("conv-1").length, 1);
  assert.equal(liveTrajectoryRefreshRevision("conv-1"), before);

  store.applyEvent({ type: "rebased", conversation_id: "conv-1", seq: 11 });
  assert.equal(liveTrajectoryEvents("conv-1").length, 0);
  assert.equal(liveTrajectoryRefreshRevision("conv-1"), before + 1);
});

test("manual compaction terminal events retain status and stay conversation-scoped", () => {
  const targetStore = createTranscriptStore();
  const otherStore = createTranscriptStore();
  const statuses = ["compacted", "failed", "busy", "skipped"];

  for (const [index, status] of statuses.entries()) {
    targetStore.applyEvent({
      type: "manual_compaction_result",
      conversation_id: "conv-1",
      seq: index + 1,
      operationId: `operation-${index}`,
      status,
      message: status === "compacted" ? undefined : `message-${status}`,
    });
    targetStore.flush();
    assert.deepEqual(targetStore.getSnapshot().manualCompactionResult, {
      operationId: `operation-${index}`,
      status,
      message: status === "compacted" ? "" : `message-${status}`,
    });
  }

  assert.equal(otherStore.getSnapshot().manualCompactionResult, null);
});

test("manual compaction terminal frames tolerate malformed payloads (defect #1)", () => {
  const store = createTranscriptStore();
  // 唯一直读载荷形状的分支必须防御式解构：可靠 ingress journal 会重放本帧，缺
  // 字段/畸形帧一旦抛错会在每次重订阅时复现。以下畸形帧全部丢弃且绝不抛错。
  assert.doesNotThrow(() => {
    // 无 operationId。
    store.applyEvent({ type: "manual_compaction_result", conversation_id: "conv-1", seq: 1 });
    // operationId 非字符串。
    store.applyEvent({
      type: "manual_compaction_result",
      conversation_id: "conv-1",
      seq: 2,
      operationId: 123,
      status: "failed",
    });
    // status 不在白名单。
    store.applyEvent({
      type: "manual_compaction_result",
      conversation_id: "conv-1",
      seq: 3,
      operationId: "op-bogus-status",
      status: "bogus",
    });
    // operationId 仅空白。
    store.applyEvent({
      type: "manual_compaction_result",
      conversation_id: "conv-1",
      seq: 4,
      operationId: "   ",
      status: "failed",
    });
    store.flush();
  });
  assert.equal(store.getSnapshot().manualCompactionResult, null);

  // 合法帧仍正常受理；message 非字符串降级为空串。
  store.applyEvent({
    type: "manual_compaction_result",
    conversation_id: "conv-1",
    seq: 5,
    operationId: "op-ok",
    status: "failed",
    message: 42,
  });
  store.flush();
  assert.deepEqual(store.getSnapshot().manualCompactionResult, {
    operationId: "op-ok",
    status: "failed",
    message: "",
  });
});

test("assistant meta merge never wipes an existing anchor with a later own-undefined key (defect #2)", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  // 首帧携带 usage（用量环锚点的现算输入）。
  store.applyEvent({
    type: "token",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 3,
    round: 0,
    text: "answer ",
    stopReason: "stop",
    usage: { input: 140_000, cacheRead: 9_000, output: 1_000, totalTokens: 150_000 },
  });
  store.flush();

  // 同轮后续帧带其他 meta 字段但不带 usage：旧代码会用 own-undefined
  // 键把锚点输入抹掉；修复后 usage 保留，新字段并入。
  store.applyEvent({
    type: "token",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 4,
    round: 0,
    text: "more",
    model: "claude-sonnet",
  });
  store.flush();

  const snapshot = store.getSnapshot();
  const assistantRow = allRows(snapshot).find((row) => row.kind === "assistant");
  assert.ok(assistantRow, "expected an assistant row");
  assert.equal(assistantRow.rounds[0].meta.usage.totalTokens, 150_000);
  assert.equal(assistantRow.rounds[0].meta.stopReason, "stop");
  assert.equal(assistantRow.rounds[0].meta.model, "claude-sonnet");
});

test("run lifecycle: reply renders in the live flow and folds at the next run_started", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "answer "));
  store.applyEvent(token("run-1", 4, "text"));
  store.flush();

  let snapshot = store.getSnapshot();
  assert.equal(foldedRows(snapshot).length, 0);
  assert.deepEqual(
    liveRows(snapshot).map((row) => row.kind),
    ["user", "assistant"],
  );
  assert.equal(snapshot.activeRun?.runId, "run-1");
  const assistantKey = liveRows(snapshot)[1].key;
  assert.equal(rowText(liveRows(snapshot)[1]), "answer text");

  // Reply end: rows stay in the live flow (zero DOM movement), busy clears.
  store.applyEvent(runFinished("run-1", 5));
  store.flush();
  snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun, null);
  assert.equal(foldedRows(snapshot).length, 0);
  assert.equal(liveRows(snapshot)[1].key, assistantKey, "settled row keeps its key");
  const foldRevisionBefore = snapshot.foldRevision;

  // Queue auto-send handoff: the next run folds the settled turn into the
  // virtualized region and streams into a fresh turn.
  store.applyEvent(userMessage("run-2", 6, "queued prompt"));
  store.applyEvent(runStarted("run-2", 7));
  store.applyEvent(token("run-2", 8, "second"));
  store.flush();
  snapshot = store.getSnapshot();
  assert.deepEqual(
    foldedRows(snapshot).map((row) => row.kind),
    ["user", "assistant"],
    "previous exchange folded",
  );
  assert.equal(foldedRows(snapshot)[1].key, assistantKey, "fold preserves keys");
  assert.ok(snapshot.foldRevision > foldRevisionBefore);
  assert.equal(snapshot.activeRun?.runId, "run-2");
  assert.deepEqual(
    liveRows(snapshot).map((row) => row.kind),
    ["user", "assistant"],
  );
  assert.equal(liveRows(snapshot)[0].text, "queued prompt");
  assert.equal(rowText(liveRows(snapshot)[1]), "second");
  assertUniqueKeys(snapshot);
});

test("terminal content snapshot replaces a partial stream before run_finished", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "partial"));
  store.flush();
  const assistantKey = allRows(store.getSnapshot()).find((row) => row.kind === "assistant")?.key;

  store.applyEvent(
    runContentSnapshot("run-1", 4, 1, [
      { id: "u1", kind: "user", text: "hello", attachments: [] },
      { id: "a1", kind: "assistant", text: "partial plus full tail", round: 0 },
    ]),
  );
  store.applyEvent(runFinished("run-1", 5));
  store.flush();

  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun, null);
  assert.equal(snapshot.needsHistoryRefresh, false, "authoritative terminal content is complete");
  assert.equal(
    allRows(snapshot).find((row) => row.kind === "assistant")?.key,
    assistantKey,
    "terminal correction preserves the assistant row identity",
  );
  assert.match(allRows(snapshot).map(rowText).join("\n"), /partial plus full tail/);
});

test("late terminal content snapshot repairs a settled partial turn without reviving activity", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "partial"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  assert.equal(store.getSnapshot().needsHistoryRefresh, true, "unconfirmed completion is stale");

  store.applyEvent(
    runContentSnapshot("run-1", 5, 2, [
      { id: "u1", kind: "user", text: "hello", attachments: [] },
      { id: "a1", kind: "assistant", text: "complete reply", round: 0 },
    ]),
  );
  store.flush();

  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun, null, "content correction never revives the run");
  assert.equal(snapshot.needsHistoryRefresh, false);
  assert.match(allRows(snapshot).map(rowText).join("\n"), /complete reply/);
});

test("history-required terminal confirmation preserves streamed content until history converges", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "large streamed reply"));
  store.applyEvent(
    runContentSnapshot("run-1", 4, 1, [], {
      content_complete: false,
      history_required: true,
    }),
  );
  store.applyEvent(runFinished("run-1", 5));
  store.flush();

  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun, null);
  assert.equal(snapshot.needsHistoryRefresh, true);
  assert.match(allRows(snapshot).map(rowText).join("\n"), /large streamed reply/);
  assertUniqueKeys(snapshot);
});

test("history enrichment keeps retrying until a stale settled reply is persisted", () => {
  const store = createTranscriptStore();
  const persistedUser = {
    id: "hu:m1",
    kind: "user",
    text: "hello",
    attachments: [],
    messageRef: messageRef("m1"),
  };
  store.applyEvent(
    userMessage("run-1", 1, "hello", { message_ref: wireMessageRef("m1") }),
  );
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "partial reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  assert.equal(store.getSnapshot().needsHistoryRefresh, true, "run_finished arms refresh");

  for (const attempt of [1, 2]) {
    store.applyHistorySnapshot([persistedUser], { mode: "enrich" });
    store.flush();
    const snapshot = store.getSnapshot();
    assert.equal(
      snapshot.needsHistoryRefresh,
      true,
      `user-only history attempt ${attempt} keeps refresh armed`,
    );
    assert.equal(
      allRows(snapshot).filter((row) => row.kind === "assistant").length,
      1,
      `user-only history attempt ${attempt} keeps one streamed reply`,
    );
    assert.match(allRows(snapshot).map(rowText).join("\n"), /partial reply/);
    assertUniqueKeys(snapshot);
  }

  store.applyHistorySnapshot(
    [
      persistedUser,
      {
        id: "ht:hu:m1>0",
        kind: "assistant",
        text: "complete persisted reply",
        round: 0,
      },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.needsHistoryRefresh, false, "complete history stops refresh retries");
  assert.equal(
    allRows(snapshot).filter((row) => row.kind === "assistant").length,
    1,
    "persisted reply replaces rather than duplicates the stale stream",
  );
  assert.match(allRows(snapshot).map(rowText).join("\n"), /complete persisted reply/);
  assert.doesNotMatch(allRows(snapshot).map(rowText).join("\n"), /partial reply/);
  assertUniqueKeys(snapshot);
});

test("terminal snapshot and complete history converge in either arrival order", () => {
  const historyEntries = [
    {
      id: "hu:m1",
      kind: "user",
      text: "hello",
      attachments: [],
      messageRef: messageRef("m1"),
    },
    {
      id: "ht:hu:m1>0",
      kind: "assistant",
      text: "complete reply",
      round: 0,
    },
  ];
  const terminalEntries = [
    {
      id: "u1",
      kind: "user",
      text: "hello",
      attachments: [],
      messageRef: messageRef("m1"),
    },
    { id: "a1", kind: "assistant", text: "complete reply", round: 0 },
  ];
  const createSettledStore = () => {
    const store = createTranscriptStore();
    store.applyEvent(
      userMessage("run-1", 1, "hello", { message_ref: wireMessageRef("m1") }),
    );
    store.applyEvent(runStarted("run-1", 2));
    store.applyEvent(token("run-1", 3, "partial"));
    store.applyEvent(runFinished("run-1", 4));
    store.flush();
    return store;
  };

  const snapshotFirst = createSettledStore();
  snapshotFirst.applyEvent(runContentSnapshot("run-1", 5, 1, terminalEntries));
  snapshotFirst.applyHistorySnapshot(historyEntries, { mode: "enrich" });
  snapshotFirst.flush();

  const historyFirst = createSettledStore();
  historyFirst.applyHistorySnapshot(historyEntries, { mode: "enrich" });
  historyFirst.applyEvent(runContentSnapshot("run-1", 5, 1, terminalEntries));
  historyFirst.flush();

  const snapshotFirstState = snapshotFirst.getSnapshot();
  const historyFirstState = historyFirst.getSnapshot();
  // Entry timestamps come from Date.now() at creation; the two stores are
  // built milliseconds apart, so compare rows with timestamps normalized.
  const withoutTimestamps = (rows) =>
    rows.map((row) => {
      const { timestamp: _timestamp, ...rest } = row;
      return rest;
    });
  assert.deepEqual(
    withoutTimestamps(historyFirstState.rows),
    withoutTimestamps(snapshotFirstState.rows),
  );
  assert.deepEqual(
    allRows(historyFirstState).map((row) => row.key),
    allRows(snapshotFirstState).map((row) => row.key),
  );
  assert.equal(snapshotFirstState.activeRun, null);
  assert.equal(historyFirstState.activeRun, null);
  assert.equal(snapshotFirstState.needsHistoryRefresh, false);
  assert.equal(historyFirstState.needsHistoryRefresh, false);
  assertUniqueKeys(snapshotFirstState);
  assertUniqueKeys(historyFirstState);
});

test("terminal content revisions are idempotent and cannot roll content back", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(
    runContentSnapshot("run-1", 2, 2, [
      { id: "a1", kind: "assistant", text: "newest", round: 0 },
    ]),
  );
  store.applyEvent(
    runContentSnapshot("run-1", 3, 1, [
      { id: "a1", kind: "assistant", text: "stale", round: 0 },
    ]),
  );
  store.applyEvent(runFinished("run-1", 4));
  store.flush();

  const snapshot = store.getSnapshot();
  assert.match(allRows(snapshot).map(rowText).join("\n"), /newest/);
  assert.doesNotMatch(allRows(snapshot).map(rowText).join("\n"), /stale/);
  assertUniqueKeys(snapshot);
});

test("an old run correction does not disturb a newer active run", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-old", 1));
  store.applyEvent(token("run-old", 2, "old partial"));
  store.applyEvent(runStarted("run-new", 3));
  store.applyEvent(token("run-new", 4, "new streaming"));
  store.applyEvent({
    type: "tool_status",
    conversation_id: "conv-1",
    run_id: "run-new",
    seq: 5,
    status: "Vibing",
  });
  store.applyEvent(
    runContentSnapshot("run-old", 6, 1, [
      { id: "a-old", kind: "assistant", text: "old complete", round: 0 },
    ]),
  );
  store.applyEvent(runFinished("run-old", 7));
  store.flush();

  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun?.runId, "run-new");
  assert.equal(snapshot.toolStatus, "Vibing");
  const text = allRows(snapshot).map(rowText).join("\n");
  assert.match(text, /old complete/);
  assert.match(text, /new streaming/);
});

test("a late content correction preserves a genuine provider error", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(token("run-1", 2, "partial"));
  store.applyEvent(runFinished("run-1", 3, "failed", { message: "provider exploded" }));
  store.applyEvent(
    runContentSnapshot("run-1", 4, 1, [
      { id: "a1", kind: "assistant", text: "final partial", round: 0 },
    ]),
  );
  store.flush();

  const text = allRows(store.getSnapshot()).map(rowText).join("\n");
  assert.match(text, /final partial/);
  assert.match(text, /provider exploded/);
  assert.equal(store.getSnapshot().activeRun, null);
});

test("cross-run rows never collide on key", () => {
  const store = createTranscriptStore();
  for (const runId of ["run-1", "run-2"]) {
    store.applyEvent(runStarted(runId, runId === "run-1" ? 1 : 4));
    store.applyEvent(token(runId, runId === "run-1" ? 2 : 5, "same text"));
    store.applyEvent(runFinished(runId, runId === "run-1" ? 3 : 6));
  }
  store.applyEvent(runStarted("run-3", 7));
  store.flush();
  assertUniqueKeys(store.getSnapshot());
});

test("optimistic user bubble binds to its run keeping its key", () => {
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "hi there" });
  store.flush();
  const optimisticKey = liveRows(store.getSnapshot())[0].key;

  store.applyEvent(userMessage("run-1", 1, "hi there", { client_request_id: "client-1" }));
  store.flush();
  const snapshot = store.getSnapshot();
  const users = allRows(snapshot).filter((row) => row.kind === "user");
  assert.equal(users.length, 1, "seeded echo must not duplicate the bubble");
  assert.equal(users[0].key, optimisticKey, "user bubble keeps its identity");
});

test("user_message enriches an optimistic user bubble with conversation references", () => {
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "compare prior work" });
  store.applyEvent(
    userMessage("run-1", 1, "compare prior work", {
      client_request_id: "client-1",
      referenced_conversations: [
        {
          id: "conversation-source",
          title: "Earlier investigation",
          cwd: "/workspace/source",
          updated_at: 1772000000000,
        },
      ],
    }),
  );
  store.flush();

  const users = allRows(store.getSnapshot()).filter((row) => row.kind === "user");
  assert.deepEqual(users[0].referencedConversations, [
    {
      id: "conversation-source",
      title: "Earlier investigation",
      cwd: "/workspace/source",
      updatedAt: 1772000000000,
    },
  ]);
});

test("foreign seeded user_message preserves conversation references before history refresh", () => {
  const store = createTranscriptStore();
  store.applyEvent(
    userMessage("run-foreign", 1, "compare prior work", {
      client_request_id: "someone-else",
      referenced_conversations: [
        { id: "conversation-source", title: "Earlier investigation" },
      ],
    }),
  );
  store.flush();

  const users = allRows(store.getSnapshot()).filter((row) => row.kind === "user");
  assert.deepEqual(users[0].referencedConversations, [
    { id: "conversation-source", title: "Earlier investigation" },
  ]);
});

test("a desktop identity echo binds the live turn to its persisted message id", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "same prompt"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(userMessage("run-1", 3, "same prompt", { message_id: "m1" }));
  store.applyHistorySnapshot(
    [
      {
        id: "hu:m1",
        kind: "user",
        text: "same prompt",
        attachments: [],
        messageRef: messageRef("m1"),
      },
    ],
    { mode: "replace" },
  );
  store.flush();

  const users = allRows(store.getSnapshot()).filter((row) => row.kind === "user");
  assert.equal(users.length, 1);
  assert.equal(users[0].messageRef?.messageId, "m1");
});

test("failed run appends an error entry and clears busy", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(runFinished("run-1", 2, "failed", { message: "model exploded" }));
  store.flush();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun, null);
  const text = allRows(snapshot).map((row) => rowText(row)).join("\n");
  assert.match(text, /model exploded/);
});

test("failed run error text goes through the app's failure description", () => {
  const described = [];
  const store = createTranscriptStore({
    describeRunFailure(errorCode, message) {
      described.push({ errorCode, message });
      return errorCode === "model_config_model_disabled" ? "localized: model disabled" : message;
    },
  });
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(
    runFinished("run-1", 2, "failed", {
      error_code: "model_config_model_disabled",
      message: "desktop text",
    }),
  );
  store.flush();
  const text = allRows(store.getSnapshot())
    .map((row) => rowText(row))
    .join("\n");
  assert.deepEqual(described, [
    { errorCode: "model_config_model_disabled", message: "desktop text" },
  ]);
  assert.match(text, /localized: model disabled/);
  assert.doesNotMatch(text, /desktop text/);
});

test("inferred desktop_run_lost marks the streamed copy stale so enrich adopts the persisted reply", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "partial"));
  store.applyEvent(
    runFinished("run-1", 4, "failed", {
      error_code: "desktop_run_lost",
      message: "The desktop runtime stopped reporting this run.",
    }),
  );
  store.flush();
  assert.equal(store.getSnapshot().activeRun, null);
  assert.equal(store.getSnapshot().needsHistoryRefresh, true);

  // The run actually kept going on the desktop and persisted the full reply;
  // the truncated streamed copy must not be treated as authoritative.
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "hello", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "partial plus the rest of the reply", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const text = allRows(store.getSnapshot()).map(rowText).join("\n");
  assert.match(text, /partial plus the rest of the reply/, "persisted reply adopted");
  assert.doesNotMatch(text, /stopped reporting/, "inferred error entry replaced by real content");
  assert.equal(store.getSnapshot().needsHistoryRefresh, false);
});

test("a genuine failure with confirmed terminal content stays authoritative under enrich", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "streamed reply"));
  store.applyEvent(
    runContentSnapshot("run-1", 4, 1, [
      { id: "u1", kind: "user", text: "hello", attachments: [] },
      { id: "a1", kind: "assistant", text: "streamed reply", round: 0 },
    ]),
  );
  store.applyEvent(runFinished("run-1", 5, "failed", { message: "model exploded" }));
  store.flush();

  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "hello", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "some other persisted text", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const text = allRows(store.getSnapshot()).map(rowText).join("\n");
  assert.match(text, /streamed reply/, "streamed content kept");
  assert.doesNotMatch(text, /some other persisted text/, "no wholesale adoption without contentStale");
});

test("a resurrected run reopens its truncated turn in place and finishes normally", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "part one "));
  store.applyEvent(
    runFinished("run-1", 4, "failed", {
      error_code: "desktop_run_lost",
      message: "The desktop runtime stopped reporting this run.",
    }),
  );
  store.flush();
  assert.equal(store.getSnapshot().activeRun, null);

  // The gateway falsified the loss verdict: the same run restarts and keeps
  // streaming into the same turn.
  store.applyEvent(runStarted("run-1", 5));
  store.applyEvent(token("run-1", 6, "part two"));
  store.flush();
  const live = store.getSnapshot();
  assertUniqueKeys(live);
  assert.equal(live.activeRun?.runId, "run-1", "activity restored");
  const liveText = allRows(live).map(rowText).join("\n");
  assert.match(liveText, /part one/);
  assert.match(liveText, /part two/);
  assert.doesNotMatch(liveText, /stopped reporting/, "resurrection removes the inferred error");
  assert.equal(live.needsHistoryRefresh, true, "persisted history still owns final convergence");

  store.applyEvent(runFinished("run-1", 7));
  store.flush();
  assert.equal(store.getSnapshot().activeRun, null, "genuine completion settles the revived run");
});

test("an authoritative terminal replaces an inferred loss without leaving its error", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hello"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "partial"));
  store.applyEvent(
    runFinished("run-1", 4, "failed", {
      error_code: "desktop_run_lost",
      message: "The desktop runtime stopped reporting this run.",
    }),
  );
  store.flush();

  store.applyEvent(
    runFinished("run-1", 5, "failed", {
      error_code: "provider_error",
      message: "provider failed",
    }),
  );
  store.flush();
  const snapshot = store.getSnapshot();
  const text = allRows(snapshot).map(rowText).join("\n");
  assert.match(text, /provider failed/);
  assert.doesNotMatch(text, /stopped reporting/);
  assert.equal(snapshot.needsHistoryRefresh, true, "history still owns final tail convergence");
});

test("run_queued removes the turn entirely", () => {
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "park me" });
  store.applyEvent(userMessage("run-1", 1, "park me", { client_request_id: "client-1" }));
  store.flush();
  assert.equal(allRows(store.getSnapshot()).length, 1);

  store.applyEvent({
    type: "run_queued",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 2,
    client_request_id: "client-1",
  });
  store.flush();
  assert.equal(allRows(store.getSnapshot()).length, 0, "queued prompt leaves the transcript");
});

test("first prompt: rows are exactly [user, assistant] with a stable user key", () => {
  // The reported bug: after the first prompt of a fresh conversation, an
  // avatar-only assistant row appeared above the user bubble (or the bubble
  // duplicated). The full first-prompt sequence must produce exactly one
  // user row followed by one assistant row, with the optimistic bubble's
  // identity stable throughout.
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "什么是磁重联放电" });
  store.flush();
  const userKey = allRows(store.getSnapshot())[0].key;

  store.applyEvent(
    userMessage("run-1", 1, "什么是磁重联放电", { client_request_id: "client-1" }),
  );
  store.applyEvent(runStarted("run-1", 2, { client_request_id: "client-1" }));
  // DeepSeek-style thinking-first reply with a leading meta-only token.
  store.applyEvent({
    type: "token",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 3,
    text: "",
    provider: "deepseek",
    model: "deepseek-v4",
  });
  store.applyEvent({
    type: "thinking",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 4,
    text: "思考中……",
  });
  store.applyEvent(token("run-1", 5, "磁重联是…"));
  store.applyEvent(runFinished("run-1", 6));
  store.flush();

  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => row.kind),
    ["user", "assistant"],
    "exactly one user row followed by one assistant row",
  );
  assert.equal(allRows(snapshot)[0].key, userKey, "user bubble never re-keyed");
  assertUniqueKeys(snapshot);
});

test("meta-only token never produces an assistant row", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "hi"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent({
    type: "token",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 3,
    text: "",
    provider: "openai",
    model: "gpt",
    usage: { totalTokens: 12 },
  });
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => row.kind),
    ["user"],
    "no avatar row for a content-less reply",
  );
});

test("enrich upgrades the settled turn in place (messageRef arrives)", () => {
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "edit me" });
  store.applyEvent(userMessage("run-1", 1, "edit me", { client_request_id: "client-1" }));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  const before = store.getSnapshot();
  const userRow = allRows(before).find((row) => row.kind === "user");
  assert.ok(userRow);
  assert.equal(userRow.messageRef, undefined);

  const ref = messageRef("message-1");
  store.applyHistorySnapshot(
    [
      { id: "hu:message-1", kind: "user", text: "edit me (persisted shape)", attachments: [], messageRef: ref },
      { id: "ht:hu:message-1>0", kind: "assistant", text: "reply", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  const upgraded = allRows(snapshot).find((row) => row.kind === "user");
  assert.equal(upgraded?.key, userRow.key, "row keeps its rendered key");
  assert.deepEqual(upgraded?.messageRef, ref, "messageRef attached in place");
  assert.equal(upgraded?.text, "edit me", "streamed display text is never replaced");
  assert.equal(
    allRows(snapshot).filter((row) => row.kind === "user").length,
    1,
    "text-shape mismatch cannot duplicate the bubble",
  );
});

test("enrich with a thinking-first persisted reply adds no avatar row above the user bubble", () => {
  // The screenshot scenario: the persisted assistant message starts with a
  // thinking block, so the parser emits a meta-carrier assistant entry with
  // empty text. The alignment keeps the streamed turn authoritative and the
  // row builder drops content-less rounds — the meta carrier can never
  // become a floating avatar row above the first user bubble.
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "查询磁重联" });
  store.applyEvent(userMessage("run-1", 1, "查询磁重联", { client_request_id: "client-1" }));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent({
    type: "thinking",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 3,
    text: "推理…",
  });
  store.applyEvent(token("run-1", 4, "结论"));
  store.applyEvent(runFinished("run-1", 5));
  store.flush();

  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "查询磁重联", attachments: [], messageRef: messageRef("m1") },
      // Meta-only carrier the parser emits before a leading thinking block.
      { id: "ht:hu:m1>0", kind: "assistant", text: "", round: 1, meta: { provider: "deepseek" } },
      { id: "ht:hu:m1>1", kind: "thinking", text: "推理…", round: 1 },
      { id: "ht:hu:m1>2", kind: "assistant", text: "结论", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => row.kind),
    ["user", "assistant"],
    "no assistant row above the user bubble",
  );
  assert.equal(allRows(snapshot)[0].kind, "user");
  assertUniqueKeys(snapshot);
});

test("enrich with exchanges this client never streamed repaints instead of duplicating", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "question"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();

  // History knows a second exchange (another client) that never streamed
  // here: the window is ahead of the store — replace wholesale.
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "question", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "reply", round: 1 },
      { id: "hu:m2", kind: "user", text: "next", attachments: [], messageRef: messageRef("m2", 2) },
      { id: "ht:hu:m2>0", kind: "assistant", text: "other reply", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => [row.kind, rowText(row)]),
    [
      ["user", "question"],
      ["assistant", "reply"],
      ["user", "next"],
      ["assistant", "other reply"],
    ],
    "every exchange renders exactly once",
  );
  assertUniqueKeys(snapshot);
});

test("replace keeps the active exchange and trims its persisted echo", () => {
  const store = createTranscriptStore();
  // A prior exchange lives in history; a new prompt is in flight.
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
    ],
    { mode: "replace" },
  );
  store.addOptimisticUserEntry({ clientRequestId: "client-2", text: "new prompt" });
  store.applyEvent(userMessage("run-2", 1, "new prompt", { client_request_id: "client-2" }));
  store.applyEvent(runStarted("run-2", 2, { client_request_id: "client-2" }));
  store.applyEvent(userMessage("run-2", 3, "new prompt", { message_id: "m2" }));
  store.flush();
  const userKey = allRows(store.getSnapshot()).find((row) => row.kind === "user" && row.text === "new prompt")?.key;
  assert.ok(userKey);

  // A mid-run reload returns the persisted state: the agent already stored
  // the new prompt (user-only trailing turn). It must render once — from
  // its streaming turn — with the persisted ref adopted.
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
      { id: "hu:m2", kind: "user", text: "new prompt", attachments: [], messageRef: messageRef("m2", 2) },
    ],
    { mode: "replace" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  const prompts = allRows(snapshot).filter(
    (row) => row.kind === "user" && row.text === "new prompt",
  );
  assert.equal(prompts.length, 1, "active prompt renders once");
  assert.equal(prompts[0].key, userKey, "streaming turn's bubble keeps its key");
  assert.equal(prompts[0].messageRef?.messageId, "m2", "persisted ref adopted");
  assert.equal(snapshot.activeRun?.runId, "run-2");
  assertUniqueKeys(snapshot);
});

test("rebased truncates at the edited user message in the history region", () => {
  const store = createTranscriptStore();
  store.applyHistorySnapshot(
    [
      { id: "hu:message-1", kind: "user", text: "first", attachments: [], messageRef: messageRef("message-1") },
      { id: "ht:hu:message-1>0", kind: "assistant", text: "answer", round: 1 },
      { id: "hu:message-3", kind: "user", text: "second", attachments: [], messageRef: messageRef("message-3", 2) },
    ],
    { mode: "replace" },
  );
  store.applyEvent({
    type: "rebased",
    conversation_id: "conv-1",
    run_id: "run-9",
    seq: 1,
    base_message_ref: {
      segment_index: 0,
      message_index: 2,
      segment_id: "segment-1",
      message_id: "message-3",
      role: "user",
      content_hash: "hash-message-3",
    },
  });
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => [row.kind, rowText(row)]),
    [
      ["user", "first"],
      ["assistant", "answer"],
    ],
    "transcript truncated at the edited message",
  );
});

test("rebased truncates at the edited user message in an enriched turn", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "prompt"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  store.applyHistorySnapshot(
    [{ id: "hu:m9", kind: "user", text: "prompt", attachments: [], messageRef: messageRef("m9") }],
    { mode: "enrich" },
  );
  store.flush();

  store.applyEvent({
    type: "rebased",
    conversation_id: "conv-1",
    run_id: "run-2",
    seq: 5,
    base_message_ref: { message_id: "m9", content_hash: "hash-m9" },
  });
  store.flush();
  assert.equal(allRows(store.getSnapshot()).length, 0, "edited turn removed for its re-send");
});

test("reset sync rebuilds the active turn from a runtime snapshot", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(token("run-1", 2, "will be lost"));
  store.flush();

  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-2",
    latestSeq: 3,
    reset: true,
    activity: {
      runId: "run-2",
      state: "running",
      startedSeq: 1,
      toolStatus: "Vibing",
      toolStatusIsCompaction: false,
      updatedAt: 1,
    },
    snapshot: {
      runId: "run-2",
      revision: 5,
      entriesJson: JSON.stringify([
        {
          id: "snap-1",
          kind: "assistant",
          text: "rebuilt from snapshot",
          round: 0,
          meta: { usage: { totalTokens: 150_000 }, contextRelevant: false },
        },
      ]),
      toolStatus: "Vibing",
      toolStatusIsCompaction: false,
      asOfSeq: 0,
    },
    events: [{ type: "token", conversation_id: "conv-1", run_id: "run-2", seq: 3, text: "!" }],
  });
  store.flush();

  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun?.runId, "run-2");
  assert.equal(snapshot.toolStatus, "Vibing");
  const text = allRows(snapshot).map((row) => rowText(row)).join("");
  assert.match(text, /rebuilt from snapshot/);
  assert.doesNotMatch(text, /will be lost/);
  const assistantRow = allRows(snapshot).find((row) => row.kind === "assistant");
  assert.equal(assistantRow.rounds[0].meta.usage.totalTokens, 150_000);
  assert.equal(assistantRow.rounds[0].meta.contextRelevant, false);
});

test("active sync trims a history-first copy of the running exchange", () => {
  const store = createTranscriptStore();
  store.applyHistorySnapshot(
    [
      {
        id: "hu:m1",
        kind: "user",
        text: "明天是什么天气",
        attachments: [],
        messageRef: messageRef("m1"),
      },
      {
        id: "ht:hu:m1>0",
        kind: "assistant",
        text: "请告诉我你所在的城市",
        round: 1,
      },
    ],
    { mode: "replace" },
  );

  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-1",
    latestSeq: 2,
    reset: true,
    activity: {
      runId: "run-1",
      state: "running",
      startedSeq: 2,
      toolStatus: "Vibing",
      toolStatusIsCompaction: false,
      updatedAt: 1,
    },
    snapshot: {
      runId: "run-1",
      revision: 2,
      entriesJson: JSON.stringify([
        {
          id: "snapshot-user",
          kind: "user",
          text: "明天是什么天气",
          attachments: [],
          messageId: "m1",
        },
        {
          id: "snapshot-assistant",
          kind: "assistant",
          text: "请告诉我你所在的城市",
          round: 1,
        },
      ]),
      toolStatus: "Vibing",
      toolStatusIsCompaction: false,
      asOfSeq: 2,
    },
    events: [],
  });
  store.flush();

  const snapshot = store.getSnapshot();
  assert.equal(
    allRows(snapshot).filter((row) => row.kind === "user").length,
    1,
    "history and runtime snapshot describe one prompt",
  );
  assert.equal(
    allRows(snapshot).filter((row) => row.kind === "assistant").length,
    1,
    "the partial reply also renders from one source",
  );
  assert.equal(snapshot.activeRun?.runId, "run-1");
});

test("active sync preserves an older completed exchange with the same prompt text", () => {
  const store = createTranscriptStore();
  store.applyHistorySnapshot(
    [
      {
        id: "hu:m1",
        kind: "user",
        text: "重复问题",
        attachments: [],
        messageRef: messageRef("m1"),
      },
      { id: "ht:hu:m1>0", kind: "assistant", text: "相同回答", round: 1 },
    ],
    { mode: "replace" },
  );

  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-1",
    latestSeq: 2,
    reset: true,
    activity: {
      runId: "run-2",
      state: "running",
      startedSeq: 2,
      toolStatus: "Vibing",
      toolStatusIsCompaction: false,
      updatedAt: 2,
    },
    snapshot: {
      runId: "run-2",
      revision: 2,
      entriesJson: JSON.stringify([
        {
          id: "snapshot-user",
          kind: "user",
          text: "重复问题",
          attachments: [],
          messageId: "m2",
        },
        {
          id: "snapshot-assistant",
          kind: "assistant",
          text: "相同回答，继续生成",
          round: 1,
        },
      ]),
      toolStatus: "Vibing",
      toolStatusIsCompaction: false,
      asOfSeq: 2,
    },
    events: [],
  });
  store.flush();

  const snapshot = store.getSnapshot();
  assert.equal(allRows(snapshot).filter((row) => row.kind === "user").length, 2);
  assert.equal(allRows(snapshot).filter((row) => row.kind === "assistant").length, 2);
  const text = allRows(snapshot).map((row) => rowText(row)).join("\n");
  assert.match(text, /相同回答/);
  assert.match(text, /相同回答，继续生成/);
  assert.equal(snapshot.activeRun?.runId, "run-2");
});

test("reset keeps the optimistic pending bubble and binds it on replay", () => {
  // The old pipeline wiped the live segment on reset while leaving its
  // adoption bookkeeping behind, so the replayed seed re-appended a second
  // bubble. The turn model keeps the pending turn itself.
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "hold on" });
  store.flush();
  const userKey = allRows(store.getSnapshot())[0].key;

  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-2",
    latestSeq: 2,
    reset: true,
    activity: null,
    snapshot: null,
    events: [
      userMessage("run-1", 1, "hold on", { client_request_id: "client-1" }),
      runStarted("run-1", 2, { client_request_id: "client-1" }),
    ],
  });
  store.flush();
  const snapshot = store.getSnapshot();
  const users = allRows(snapshot).filter((row) => row.kind === "user");
  assert.equal(users.length, 1, "optimistic bubble survives the reset without duplicating");
  assert.equal(users[0].key, userKey, "bubble identity survives the reset");
  assert.equal(snapshot.activeRun?.runId, "run-1");
});

test("tool status mirrors into the snapshot and clears on run end", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent({
    type: "tool_status",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 2,
    status: "Vibing",
  });
  store.flush();
  assert.equal(store.getSnapshot().toolStatus, "Vibing");

  store.applyEvent(runFinished("run-1", 3));
  store.flush();
  assert.equal(store.getSnapshot().toolStatus, null);
});

test("retry attempts mirror into the snapshot, survive plain status updates and clear on run end", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent({
    type: "tool_status",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 2,
    status: "连接已断开，正在重试 (1/5)...",
    retryAttempts: [{ attempt: 1, maxAttempts: 5, errorMessage: "503 service unavailable" }],
  });
  store.flush();
  let snapshot = store.getSnapshot();
  assert.equal(snapshot.retryAttempts.length, 1);
  assert.equal(snapshot.retryAttempts[0].attempt, 1);
  assert.equal(snapshot.retryAttempts[0].maxAttempts, 5);
  assert.equal(snapshot.retryAttempts[0].errorMessage, "503 service unavailable");

  // A status-only update (retryAttempts null) leaves the list untouched.
  store.applyEvent({
    type: "tool_status",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 3,
    status: "模型生成中...",
    retryAttempts: null,
  });
  store.flush();
  snapshot = store.getSnapshot();
  assert.equal(snapshot.toolStatus, "模型生成中...");
  assert.equal(snapshot.retryAttempts.length, 1, "plain status update keeps retry history");

  // An explicit empty array clears the list (fresh network attempt).
  store.applyEvent({
    type: "tool_status",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 4,
    status: "模型生成中...",
    retryAttempts: [],
  });
  store.flush();
  assert.equal(store.getSnapshot().retryAttempts.length, 0);

  store.applyEvent({
    type: "tool_status",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 5,
    status: "连接已断开，正在重试 (1/5)...",
    retryAttempts: [{ attempt: 1, maxAttempts: 5, errorMessage: "rate limited" }],
  });
  store.applyEvent(runFinished("run-1", 6));
  store.flush();
  assert.equal(store.getSnapshot().retryAttempts.length, 0, "run end clears retry history");
});

test("retry attempts reset at the next run_started", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent({
    type: "tool_status",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 2,
    status: "连接已断开，正在重试 (2/5)...",
    retryAttempts: [
      { attempt: 1, maxAttempts: 5, errorMessage: "503" },
      { attempt: 2, maxAttempts: 5, errorMessage: "timeout" },
    ],
  });
  store.flush();
  assert.equal(store.getSnapshot().retryAttempts.length, 2);

  store.applyEvent(runStarted("run-2", 3));
  store.flush();
  assert.equal(store.getSnapshot().retryAttempts.length, 0);
});

test("replay idempotency: a resubscribe replaying applied events changes nothing", () => {
  const store = createTranscriptStore();
  const events = [
    userMessage("run-1", 1, "hello", { client_request_id: "client-1" }),
    runStarted("run-1", 2),
    token("run-1", 3, "answer "),
    token("run-1", 4, "text"),
  ];
  for (const event of events) {
    store.applyEvent(event);
  }
  store.flush();
  const before = store.getSnapshot();
  assert.equal(allRows(before).length, 2);
  assert.equal(rowText(allRows(before)[1]), "answer text");

  // Conversation switch-back: the transport re-subscribes from after_seq=0
  // and the gateway replays the whole buffered log plus one new event.
  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-1",
    latestSeq: 5,
    reset: false,
    activity: {
      runId: "run-1",
      state: "running",
      startedSeq: 2,
      toolStatus: null,
      toolStatusIsCompaction: false,
      updatedAt: 1,
    },
    snapshot: null,
    events: [...events, token("run-1", 5, "!")],
  });
  store.flush();

  const snapshot = store.getSnapshot();
  const users = allRows(snapshot).filter((row) => row.kind === "user");
  const assistants = allRows(snapshot).filter((row) => row.kind === "assistant");
  assert.equal(users.length, 1, "exactly one user bubble after replay");
  assert.equal(assistants.length, 1, "exactly one assistant row after replay");
  assert.equal(rowText(assistants[0]), "answer text!", "only the new token applied");
  assertUniqueKeys(snapshot);
});

test("snapshot as_of_seq is a replay barrier: overlapping events are dropped", () => {
  const store = createTranscriptStore();
  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-1",
    latestSeq: 5,
    reset: false,
    activity: {
      runId: "run-1",
      state: "running",
      startedSeq: 2,
      toolStatus: null,
      toolStatusIsCompaction: false,
      updatedAt: 1,
    },
    snapshot: {
      runId: "run-1",
      revision: 3,
      entriesJson: JSON.stringify([
        { id: "snap-assistant", kind: "assistant", text: "answer text", round: 0 },
      ]),
      toolStatus: null,
      toolStatusIsCompaction: false,
      asOfSeq: 4,
    },
    events: [token("run-1", 3, "answer "), token("run-1", 4, "text"), token("run-1", 5, "!")],
  });
  store.flush();
  const snapshot = store.getSnapshot();
  const text = allRows(snapshot).map((row) => rowText(row)).join("");
  assert.equal(text, "answer text!", "snapshot content is not double-applied");
});

test("inline snapshot events carry as_of_seq and drop the overlapping tail", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent({
    type: "snapshot",
    conversation_id: "conv-1",
    run_id: "run-1",
    revision: 7,
    entries_json: JSON.stringify([
      { id: "snap-assistant", kind: "assistant", text: "full text so far", round: 0 },
    ]),
    as_of_seq: 6,
  });
  store.applyEvent(token("run-1", 5, "stale "));
  store.applyEvent(token("run-1", 6, "stale"));
  store.applyEvent(token("run-1", 7, " and more"));
  store.flush();
  const text = allRows(store.getSnapshot()).map((row) => rowText(row))
    .join("");
  assert.equal(text, "full text so far and more");
});

test("stray run_finished for a non-active run never settles the streaming turn", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-b", 1));
  store.applyEvent(token("run-b", 2, "streaming"));
  store.applyEvent({
    type: "tool_status",
    conversation_id: "conv-1",
    run_id: "run-b",
    seq: 3,
    status: "Vibing",
  });
  store.flush();

  store.applyEvent(runFinished("run-a", 4, "failed", { message: "queued run failed" }));
  store.flush();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun?.runId, "run-b", "active run unchanged");
  assert.equal(snapshot.toolStatus, "Vibing", "tool status unchanged");
  assert.equal(
    allRows(snapshot).some((row) => rowText(row).includes("streaming")),
    true,
    "streaming row still live",
  );

  store.applyEvent(runFinished("run-b", 5));
  store.flush();
  assert.equal(store.getSnapshot().activeRun, null);
});

test("run_finished settles only its own turn; foreign turns stay live", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-a", 1));
  store.applyEvent(token("run-a", 2, "reply a"));
  // A queued command's seeded user message (run-b) plus a not-yet-bound
  // optimistic echo arrive while run-a is still streaming.
  store.applyEvent(userMessage("run-b", 3, "queued prompt"));
  store.addOptimisticUserEntry({ clientRequestId: "client-c", text: "pending echo" });
  store.applyEvent(runFinished("run-a", 4));
  store.flush();

  assert.equal(store.getSnapshot().activeRun, null);
  store.applyEvent(runStarted("run-b", 5));
  store.applyEvent(token("run-b", 6, "reply b"));
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    foldedRows(snapshot).map((row) => rowText(row)),
    ["reply a"],
    "fold took only run-a's turn",
  );
  assert.deepEqual(
    liveRows(snapshot).map((row) => rowText(row)),
    ["queued prompt", "reply b", "pending echo"],
    "run-b's reply renders with its own prompt; the pending echo stays live",
  );
  assertUniqueKeys(snapshot);
});

test("interleaved run_queued compensation still removes the bound bubble", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-a", 1));
  store.addOptimisticUserEntry({ clientRequestId: "client-b", text: "park me" });
  store.applyEvent(userMessage("run-b", 2, "park me", { client_request_id: "client-b" }));
  store.applyEvent(runFinished("run-a", 3));
  store.applyEvent(runStarted("run-x", 4));
  store.applyEvent({
    type: "run_queued",
    conversation_id: "conv-1",
    run_id: "run-b",
    seq: 5,
    client_request_id: "client-b",
  });
  store.flush();
  const snapshot = store.getSnapshot();
  assert.equal(
    allRows(snapshot).some((row) => rowText(row) === "park me"),
    false,
    "queued prompt left the transcript entirely",
  );
});

test("reset folds the settled turn instead of dropping the last reply", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "question"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "the reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  const keysBefore = allRows(store.getSnapshot()).map((row) => row.key);
  assert.equal(keysBefore.length, 2);

  // Gateway restart while idle: epoch reset with nothing to replay.
  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-2",
    latestSeq: 0,
    reset: true,
    activity: null,
    snapshot: null,
    events: [],
  });
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    foldedRows(snapshot).map((row) => row.key),
    keysBefore,
    "settled exchange folded with stable keys",
  );
  assert.equal(liveRows(snapshot).length, 0);
});

test("identical prompts across exchanges keep distinct keys through enrich", () => {
  const store = createTranscriptStore();
  for (const [runId, base] of [
    ["run-1", 0],
    ["run-2", 4],
  ]) {
    store.applyEvent(userMessage(runId, base + 1, "继续"));
    store.applyEvent(runStarted(runId, base + 2));
    store.applyEvent(token(runId, base + 3, runId === "run-1" ? "第一次回复" : "第二次回复"));
    store.applyEvent(runFinished(runId, base + 4));
  }
  store.flush();
  const before = store.getSnapshot();
  assertUniqueKeys(before);
  const keysBefore = allRows(before).map((row) => row.key);

  store.applyHistorySnapshot(
    [
      { id: "hu:ma", kind: "user", text: "继续", attachments: [], messageRef: messageRef("ma") },
      { id: "ht:hu:ma>0", kind: "assistant", text: "第一次回复", round: 1 },
      { id: "hu:mb", kind: "user", text: "继续", attachments: [], messageRef: messageRef("mb", 2) },
      { id: "ht:hu:mb>0", kind: "assistant", text: "第二次回复", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => row.key),
    keysBefore,
    "identical texts keep their own row identities",
  );
  const refs = allRows(snapshot)
    .filter((row) => row.kind === "user")
    .map((row) => row.messageRef?.messageId);
  assert.deepEqual(refs, ["ma", "mb"], "each occurrence adopts its own ref, in order");
  assertUniqueKeys(snapshot);
});

test("multi-viewer: seeded events alone render one exchange, replays are no-ops", () => {
  const store = createTranscriptStore();
  const events = [
    userMessage("run-1", 1, "their prompt", { client_request_id: "someone-else" }),
    runStarted("run-1", 2),
    token("run-1", 3, "their reply"),
    runFinished("run-1", 4),
  ];
  for (const event of events) {
    store.applyEvent(event);
  }
  for (const event of events) {
    store.applyEvent(event);
  }
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => [row.kind, rowText(row)]),
    [
      ["user", "their prompt"],
      ["assistant", "their reply"],
    ],
  );
  assertUniqueKeys(snapshot);
});

test("entryCount tracks history entries plus turn content", () => {
  const store = createTranscriptStore();
  assert.equal(store.getSnapshot().entryCount, 0);
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old", attachments: [] },
      { id: "ht:hu:m1>0", kind: "assistant", text: "reply", round: 1 },
    ],
    { mode: "replace" },
  );
  store.applyEvent(userMessage("run-1", 1, "new"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "streaming"));
  store.flush();
  assert.equal(store.getSnapshot().entryCount, 4);
});

test("a turn folding behind an earlier pending turn still enters the folded region", () => {
  const store = createTranscriptStore();
  // This client's prompt waits (pending) while a foreign run completes.
  store.addOptimisticUserEntry({ clientRequestId: "client-a", text: "waiting prompt" });
  store.applyEvent(userMessage("run-b", 1, "foreign prompt"));
  store.applyEvent(runStarted("run-b", 2));
  store.applyEvent(token("run-b", 3, "foreign reply"));
  store.applyEvent(runFinished("run-b", 4));
  // This client's run starts: the foreign exchange folds even though the
  // pending turn precedes it in creation order.
  store.applyEvent(userMessage("run-a", 5, "waiting prompt", { client_request_id: "client-a" }));
  store.applyEvent(runStarted("run-a", 6, { client_request_id: "client-a" }));
  store.applyEvent(token("run-a", 7, "own reply"));
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    foldedRows(snapshot).map((row) => rowText(row)),
    ["foreign prompt", "foreign reply"],
    "the completed foreign exchange is virtualized",
  );
  assert.deepEqual(
    liveRows(snapshot).map((row) => rowText(row)),
    ["waiting prompt", "own reply"],
  );
  assertUniqueKeys(snapshot);
});

test("reset with the run gone settles the turn and enrich adopts the persisted reply", () => {
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "prompt" });
  store.applyEvent(userMessage("run-1", 1, "prompt", { client_request_id: "client-1" }));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "partial"));
  store.flush();

  // Gateway restarted; the run finished during the gap and the replay no
  // longer covers it.
  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-2",
    latestSeq: 0,
    reset: true,
    activity: null,
    snapshot: null,
    events: [],
  });
  store.flush();
  let snapshot = store.getSnapshot();
  const userKey = allRows(snapshot).find((row) => row.kind === "user")?.key;
  assert.ok(userKey, "the prompt bubble survives the reset");
  assert.equal(snapshot.activeRun, null);

  // The idle enrich (triggered by the history upsert) adopts the persisted
  // reply into the settled turn — no zombie pending turn blocks it.
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "prompt", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "the full persisted reply", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();
  snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => [row.kind, rowText(row)]),
    [
      ["user", "prompt"],
      ["assistant", "the full persisted reply"],
    ],
    "the persisted reply appears exactly once",
  );
  assert.equal(
    allRows(snapshot).find((row) => row.kind === "user")?.key,
    userKey,
    "the bubble never re-keyed",
  );
});

test("reset with the run gone and no replay keeps the streamed reply until history catches up", () => {
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "prompt" });
  store.applyEvent(userMessage("run-1", 1, "prompt", { client_request_id: "client-1" }));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "full streamed reply"));
  store.flush();

  // The client saw the whole reply; only run_finished was lost. Gateway
  // restarted → epoch reset with an empty replay: the streamed entries are
  // the reply's only copy and must survive.
  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-2",
    latestSeq: 0,
    reset: true,
    activity: null,
    snapshot: null,
    events: [],
  });
  store.flush();
  let snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun, null);
  assert.equal(
    allRows(snapshot).some((row) => rowText(row) === "full streamed reply"),
    true,
    "the reply's only copy survives the reset",
  );

  // An enrich racing the desktop's post-run flush (user-only twin) must not
  // blank it either.
  store.applyHistorySnapshot(
    [{ id: "hu:m1", kind: "user", text: "prompt", attachments: [], messageRef: messageRef("m1") }],
    { mode: "enrich" },
  );
  store.flush();
  snapshot = store.getSnapshot();
  assert.equal(
    allRows(snapshot).some((row) => rowText(row) === "full streamed reply"),
    true,
    "a reply-less history window never blanks the kept content",
  );

  // Once the flush lands, the persisted reply is authoritative for the
  // stale-marked turn (the kept content may have been incomplete).
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "prompt", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "full persisted reply", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();
  snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => rowText(row)),
    ["prompt", "full persisted reply"],
    "the persisted reply replaces the stale copy exactly once",
  );
  assertUniqueKeys(snapshot);
});

test("rebased with duplicate prompt texts truncates at the edited message, not the first hash match", () => {
  const store = createTranscriptStore();
  store.applyHistorySnapshot(
    [
      {
        id: "hu:m1",
        kind: "user",
        text: "hello",
        attachments: [],
        messageRef: { ...messageRef("m1"), contentHash: "same-hash" },
      },
      { id: "ht:hu:m1>0", kind: "assistant", text: "reply one", round: 1 },
      {
        id: "hu:m2",
        kind: "user",
        text: "hello",
        attachments: [],
        messageRef: { ...messageRef("m2", 2), contentHash: "same-hash" },
      },
      { id: "ht:hu:m2>0", kind: "assistant", text: "reply two", round: 1 },
    ],
    { mode: "replace" },
  );
  store.applyEvent({
    type: "rebased",
    conversation_id: "conv-1",
    run_id: "run-9",
    seq: 1,
    base_message_ref: { message_id: "m2", content_hash: "same-hash" },
  });
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => rowText(row)),
    ["hello", "reply one"],
    "the first exchange survives",
  );
});

test("streaming commits keep the folded prefix rows identity-stable", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "one"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "first reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.applyEvent(userMessage("run-2", 5, "two"));
  store.applyEvent(runStarted("run-2", 6));
  store.flush();
  const before = store.getSnapshot();
  assert.equal(before.liveStartIndex, 2);

  store.applyEvent(token("run-2", 7, "streaming "));
  store.flush();
  store.applyEvent(token("run-2", 8, "more"));
  store.flush();
  const after = store.getSnapshot();
  assert.equal(after.liveStartIndex, 2);
  for (let index = 0; index < after.liveStartIndex; index += 1) {
    assert.equal(
      after.rows[index],
      before.rows[index],
      "token deltas must not re-derive the folded prefix's row objects",
    );
  }
  assert.equal(rowText(liveRows(after)[1]), "streaming more");
});

test("fold is a pure data transition: keys carry over and the boundary moves", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "prompt"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "the reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  const settled = store.getSnapshot();
  assert.equal(settled.liveStartIndex, 0, "settled turn still lives in the unfolded suffix");
  const settledKeys = settled.rows.map((row) => row.key);

  // The next run_started folds the settled turn: its rows keep their keys in
  // the same single list, so React reconciles them in place (no remount) and
  // the key-addressed virtualizer measurements survive.
  store.applyEvent(userMessage("run-2", 5, "next prompt"));
  store.applyEvent(runStarted("run-2", 6));
  store.flush();
  const folded = store.getSnapshot();
  assert.equal(folded.liveStartIndex, settledKeys.length, "boundary moved past the folded turn");
  assert.deepEqual(
    folded.rows.slice(0, settledKeys.length).map((row) => row.key),
    settledKeys,
    "keys are unchanged across the fold",
  );

  // After the fold, streaming commits reuse the folded prefix identically.
  const foldedPrefix = folded.rows.slice(0, folded.liveStartIndex);
  store.applyEvent(token("run-2", 7, "next reply"));
  store.flush();
  const streaming = store.getSnapshot();
  for (const [index, row] of foldedPrefix.entries()) {
    assert.equal(streaming.rows[index], row, "folded prefix rows stay identity-stable");
  }
});

test("replace keeps a settled exchange whose persistence lags the fetched window", () => {
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "old prompt"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "old reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  // Enrich attaches the persisted ref to the settled exchange.
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old prompt", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
    ],
    { mode: "enrich" },
  );
  // A second exchange settles…
  store.applyEvent(userMessage("run-2", 5, "new prompt"));
  store.applyEvent(runStarted("run-2", 6));
  store.applyEvent(token("run-2", 7, "new reply"));
  store.applyEvent(runFinished("run-2", 8));
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old prompt", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
      { id: "hu:m2", kind: "user", text: "new prompt", attachments: [], messageRef: messageRef("m2", 2) },
      { id: "ht:hu:m2>0", kind: "assistant", text: "new reply", round: 1 },
    ],
    { mode: "enrich" },
  );
  // …and a third finishes but is NOT yet in the refetched window when the
  // user clicks load-more.
  store.applyEvent(userMessage("run-3", 9, "fresh prompt"));
  store.applyEvent(runStarted("run-3", 10));
  store.applyEvent(token("run-3", 11, "fresh reply"));
  store.applyEvent(runFinished("run-3", 12));
  store.flush();

  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old prompt", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
      { id: "hu:m2", kind: "user", text: "new prompt", attachments: [], messageRef: messageRef("m2", 2) },
      { id: "ht:hu:m2>0", kind: "assistant", text: "new reply", round: 1 },
    ],
    { mode: "replace" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  const texts = allRows(snapshot).map((row) => rowText(row));
  assert.deepEqual(
    texts,
    ["old prompt", "old reply", "new prompt", "new reply", "fresh prompt", "fresh reply"],
    "the just-finished exchange survives a lagging reload",
  );
  assertUniqueKeys(snapshot);
});

test("replace keeps the settled reply when only its user message reached the fetched window", () => {
  // The desktop reports run_finished before its post-run history flush lands,
  // so a re-open racing that flush fetches a window whose last turn is the
  // persisted prompt WITHOUT its reply. The settled turn holds the only copy
  // of the reply and must survive, with the echo trimmed and its ref adopted.
  const store = createTranscriptStore();
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
    ],
    { mode: "replace" },
  );
  store.applyEvent(userMessage("run-2", 1, "new prompt"));
  store.applyEvent(runStarted("run-2", 2));
  store.applyEvent(token("run-2", 3, "new reply"));
  store.applyEvent(runFinished("run-2", 4));
  // Switching away folds the settled turn; switching back replace-loads.
  store.foldSettledTurns();
  store.flush();

  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
      {
        id: "hu:m2",
        kind: "user",
        text: "new prompt",
        attachments: [],
        messageRef: messageRef("m2", 2),
      },
    ],
    { mode: "replace" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => rowText(row)),
    ["old", "old reply", "new prompt", "new reply"],
    "the streamed reply survives the user-only echo",
  );
  const prompts = allRows(snapshot).filter(
    (row) => row.kind === "user" && row.text === "new prompt",
  );
  assert.equal(prompts.length, 1, "prompt renders once");
  assert.equal(prompts[0].messageRef?.messageId, "m2", "persisted ref adopted");
  assertUniqueKeys(snapshot);
});

test("replace keeps a ref-matched settled reply whose window twin is still user-only", () => {
  // Same race, but the idle enrich already attached the persisted ref to the
  // settled turn before the reload (its twin was user-only then too) — the
  // ref match must not count a reply-less twin as coverage.
  const store = createTranscriptStore();
  store.applyEvent(userMessage("run-1", 1, "prompt"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();
  store.applyHistorySnapshot(
    [
      {
        id: "hu:m1",
        kind: "user",
        text: "prompt",
        attachments: [],
        messageRef: messageRef("m1"),
      },
    ],
    { mode: "enrich" },
  );
  store.flush();

  store.applyHistorySnapshot(
    [
      {
        id: "hu:m1",
        kind: "user",
        text: "prompt",
        attachments: [],
        messageRef: messageRef("m1"),
      },
    ],
    { mode: "replace" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  assert.deepEqual(
    allRows(snapshot).map((row) => rowText(row)),
    ["prompt", "reply"],
    "the streamed reply survives across enrich + replace",
  );
  const prompts = allRows(snapshot).filter((row) => row.kind === "user");
  assert.equal(prompts.length, 1, "prompt renders once");
  assertUniqueKeys(snapshot);
});

test("enrich repaint keeps a settled reply whose window twin is still user-only", () => {
  // The guarded full repaint (history ahead of the store) must not drop a
  // settled turn whose persisted twin carries no reply yet.
  const store = createTranscriptStore();
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
    ],
    { mode: "replace" },
  );
  store.applyEvent(userMessage("run-2", 1, "our prompt"));
  store.applyEvent(runStarted("run-2", 2));
  store.applyEvent(token("run-2", 3, "our reply"));
  store.applyEvent(runFinished("run-2", 4));
  store.flush();

  // History knows a foreign exchange this client never streamed (forcing the
  // repaint path) while our exchange's reply flush is still in flight.
  store.applyHistorySnapshot(
    [
      { id: "hu:m1", kind: "user", text: "old", attachments: [], messageRef: messageRef("m1") },
      { id: "ht:hu:m1>0", kind: "assistant", text: "old reply", round: 1 },
      { id: "hu:m2", kind: "user", text: "foreign", attachments: [], messageRef: messageRef("m2", 2) },
      { id: "ht:hu:m2>0", kind: "assistant", text: "foreign reply", round: 1 },
      {
        id: "hu:m3",
        kind: "user",
        text: "our prompt",
        attachments: [],
        messageRef: messageRef("m3", 4),
      },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  const texts = allRows(snapshot).map((row) => rowText(row));
  assert.deepEqual(
    texts,
    ["old", "old reply", "foreign", "foreign reply", "our prompt", "our reply"],
    "the streamed reply survives the repaint",
  );
  assert.equal(
    allRows(snapshot).filter((row) => row.kind === "user" && row.text === "our prompt").length,
    1,
    "prompt renders once",
  );
  assertUniqueKeys(snapshot);
});

test("enrich repaint skips a queued prompt's echo when pairing the lagged reply", () => {
  const store = createTranscriptStore();
  // First exchange of a fresh conversation streams and settles.
  store.applyEvent(userMessage("run-1", 1, "first prompt"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "first reply"));
  store.applyEvent(runFinished("run-1", 4));
  store.flush();

  // A queued next prompt's persist overtook the lagging reply flush (the
  // first exchange's write waits on the title lookahead): the fetched window
  // carries both prompts and no replies, forcing the guarded repaint. The
  // queued echo must be skipped — not treated as a pairing stop — so the
  // reply's turn right behind it stays protected.
  store.applyHistorySnapshot(
    [
      {
        id: "hu:m1",
        kind: "user",
        text: "first prompt",
        attachments: [],
        messageRef: messageRef("m1"),
      },
      {
        id: "hu:m2",
        kind: "user",
        text: "queued prompt",
        attachments: [],
        messageRef: messageRef("m2", 1),
      },
    ],
    { mode: "enrich" },
  );
  store.flush();
  const snapshot = store.getSnapshot();
  const texts = allRows(snapshot).map((row) => rowText(row));
  assert.equal(texts.includes("first reply"), true, "the lagged reply survives");
  assert.equal(
    allRows(snapshot).filter((row) => row.kind === "user" && row.text === "first prompt").length,
    1,
    "the paired prompt renders once",
  );
  assert.equal(
    allRows(snapshot).filter((row) => row.kind === "user" && row.text === "queued prompt").length,
    1,
    "the queued prompt's echo still renders from history",
  );
  assertUniqueKeys(snapshot);
});

test("a stray run_finished drops the stray turn, keeps activeRun, and fires onDivergence once", () => {
  let divergences = 0;
  const store = createTranscriptStore({
    onDivergence: () => {
      divergences += 1;
    },
  });
  store.applyEvent(runStarted("run-a", 1));
  store.applyEvent(token("run-a", 2, "reply a"));
  store.applyEvent(userMessage("run-b", 3, "queued prompt"));
  store.flush();
  assert.equal(
    allRows(store.getSnapshot()).some((row) => rowText(row) === "queued prompt"),
    true,
  );

  store.applyEvent(
    runFinished("run-b", 4, "failed", { message: "superseded", reason: "superseded" }),
  );
  store.flush();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun?.runId, "run-a", "active run untouched");
  assert.equal(
    allRows(snapshot).some((row) => rowText(row) === "queued prompt"),
    false,
    "stray turn dropped",
  );
  assert.equal(
    allRows(snapshot).some((row) => rowText(row) === "reply a"),
    true,
    "streaming turn untouched",
  );
  assert.equal(divergences, 1);

  // A second stray in the same burst is debounced.
  store.applyEvent(runFinished("run-c", 5, "failed", { message: "also stray" }));
  store.flush();
  assert.equal(store.getSnapshot().activeRun?.runId, "run-a");
  assert.equal(divergences, 1, "one signal per applied sync");

  // The resulting resync re-arms the signal for a later divergence.
  store.applySync({
    conversationId: "conv-1",
    streamEpoch: "epoch-1",
    latestSeq: 5,
    reset: false,
    activity: {
      runId: "run-a",
      state: "running",
      startedSeq: 1,
      toolStatus: null,
      toolStatusIsCompaction: false,
      updatedAt: 1,
    },
    snapshot: null,
    events: [],
  });
  store.applyEvent(runFinished("run-d", 6, "failed", { message: "stray again" }));
  store.flush();
  assert.equal(divergences, 2, "signal re-armed after the sync");
});

test("a matching run_finished settles the run without firing onDivergence", () => {
  let divergences = 0;
  const store = createTranscriptStore({
    onDivergence: () => {
      divergences += 1;
    },
  });
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(token("run-1", 2, "answer"));
  store.applyEvent(runFinished("run-1", 3));
  store.flush();
  const snapshot = store.getSnapshot();
  assert.equal(snapshot.activeRun, null, "matching terminal settles the run");
  assert.equal(
    allRows(snapshot).some((row) => rowText(row) === "answer"),
    true,
  );
  assert.equal(divergences, 0);
});

test("visible tab: a large live reply batches content deltas before the next frame", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-budget", 1));
  store.applyEvent(token("run-budget", 2, "x".repeat(60_000)));
  store.flush();

  const originalDocument = globalThis.document;
  const originalRequestAnimationFrame = globalThis.requestAnimationFrame;
  const originalCancelAnimationFrame = globalThis.cancelAnimationFrame;
  const originalSetTimeout = globalThis.setTimeout;
  const originalClearTimeout = globalThis.clearTimeout;
  const timers = [];
  const frames = [];
  let emits = 0;
  store.subscribe(() => {
    emits += 1;
  });

  try {
    globalThis.document = { visibilityState: "visible" };
    globalThis.requestAnimationFrame = (callback) => {
      frames.push(callback);
      return 31;
    };
    globalThis.cancelAnimationFrame = () => {};
    globalThis.setTimeout = (callback, delay) => {
      timers.push({ callback, delay });
      return timers.length;
    };
    globalThis.clearTimeout = () => {};

    store.applyEvent(token("run-budget", 3, "tail"));
    assert.deepEqual(timers.map((timer) => timer.delay), [64]);
    assert.equal(frames.length, 0);
    assert.equal(emits, 0);

    timers[0].callback();
    assert.equal(frames.length, 1);
    frames[0]();
    assert.equal(emits, 1);
    assert.ok(rowText(allRows(store.getSnapshot()).at(-1)).endsWith("tail"));
  } finally {
    if (originalDocument === undefined) delete globalThis.document;
    else globalThis.document = originalDocument;
    if (originalRequestAnimationFrame === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = originalRequestAnimationFrame;
    if (originalCancelAnimationFrame === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = originalCancelAnimationFrame;
    globalThis.setTimeout = originalSetTimeout;
    globalThis.clearTimeout = originalClearTimeout;
  }
});

function installHiddenTab() {
  const rafCalls = { count: 0 };
  globalThis.document = { visibilityState: "hidden" };
  globalThis.requestAnimationFrame = () => {
    rafCalls.count += 1;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {};
  const uninstall = () => {
    delete globalThis.document;
    delete globalThis.requestAnimationFrame;
    delete globalThis.cancelAnimationFrame;
  };
  return { rafCalls, uninstall };
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

test("hidden tab: streamed deltas coalesce into one timer-driven commit instead of rAF", async () => {
  const { rafCalls, uninstall } = installHiddenTab();
  try {
    const store = createTranscriptStore();
    store.applyEvent(userMessage("run-h", 1, "hello"));
    store.applyEvent(runStarted("run-h", 2));

    let emits = 0;
    store.subscribe(() => {
      emits += 1;
    });
    const revisionBefore = store.getSnapshot().revision;

    for (let i = 0; i < 5; i++) {
      store.applyEvent(token("run-h", 3 + i, `chunk-${i} `));
    }
    assert.equal(rafCalls.count, 0, "hidden tab must not schedule via rAF");
    assert.equal(emits, 0, "deltas coalesce; nothing commits synchronously");
    assert.equal(store.getSnapshot().revision, revisionBefore);

    await sleep(400);
    assert.equal(emits, 1, "one timer-driven commit for the whole burst");
    const text = allRows(store.getSnapshot())
      .map((row) => rowText(row))
      .join("\n");
    for (let i = 0; i < 5; i++) {
      assert.ok(text.includes(`chunk-${i}`), `chunk-${i} committed`);
    }
  } finally {
    uninstall();
  }
});

test("hidden tab: flush() commits immediately and cancels the pending timer", async () => {
  const { uninstall } = installHiddenTab();
  try {
    const store = createTranscriptStore();
    store.applyEvent(userMessage("run-f", 1, "hello"));
    store.applyEvent(runStarted("run-f", 2));

    let emits = 0;
    store.subscribe(() => {
      emits += 1;
    });

    store.applyEvent(token("run-f", 3, "tail text"));
    assert.equal(emits, 0);

    store.flush();
    assert.equal(emits, 1, "flush commits synchronously");
    const text = allRows(store.getSnapshot())
      .map((row) => rowText(row))
      .join("\n");
    assert.ok(text.includes("tail text"));

    await sleep(400);
    assert.equal(emits, 1, "the canceled hidden timer must not double-commit");
  } finally {
    uninstall();
  }
});

// ---------------------------------------------------------------------------
// Edit-resend identity binding (message_ref on user_message / forwarded
// identity echo / rebase divergence). Regression suite for the "consecutive
// GUI edits render every past version as its own user bubble" bug: the new
// prompt's stable identity must enter the stream so the NEXT rebased can
// anchor on it.

function wireMessageRef(messageId, messageIndex = 0) {
  return {
    segment_index: 0,
    message_index: messageIndex,
    segment_id: "segment-1",
    message_id: messageId,
    role: "user",
    content_hash: `hash-${messageId}`,
  };
}

function rebasedEvent(seq, baseMessageId, baseIndex = 0) {
  return {
    type: "rebased",
    conversation_id: "conv-1",
    seq,
    base_message_ref: wireMessageRef(baseMessageId, baseIndex),
    reason: "edit_resend",
  };
}

test("user_message binds its message_ref so consecutive GUI edits truncate instead of piling up", () => {
  const store = createTranscriptStore();
  let seq = 0;
  const editRound = (runId, messageId, text, baseMessageId) => {
    if (baseMessageId) {
      store.applyEvent(rebasedEvent(++seq, baseMessageId));
    }
    store.applyEvent(runStarted(runId, ++seq));
    store.applyEvent(
      userMessage(runId, ++seq, text, { message_ref: wireMessageRef(messageId) }),
    );
    store.applyEvent(token(runId, ++seq, `reply to ${text}`));
    store.applyEvent(runFinished(runId, ++seq));
  };

  editRound("run-1", "m1", "v1");
  editRound("run-2", "m2", "v2", "m1");
  editRound("run-3", "m3", "v3", "m2");
  store.flush();

  const users = allRows(store.getSnapshot()).filter((row) => row.kind === "user");
  assert.deepEqual(
    users.map((row) => rowText(row)),
    ["v3"],
    "each edit replaces the previous version; only the latest bubble remains",
  );
  assert.equal(users[0].messageRef?.messageId, "m3", "latest bubble carries its own ref");
});

test("forwarded identity echo retrofits the persisted ref onto a seeded turn", () => {
  const store = createTranscriptStore();
  store.addOptimisticUserEntry({ clientRequestId: "client-1", text: "webui prompt" });
  // Gateway-seeded user_message (no ref — ids are minted at desktop persist
  // time), then the identity-bearing desktop echo the gateway forwards once.
  // The single user slot upserts identity instead of adding a bubble.
  store.applyEvent(userMessage("run-1", 1, "webui prompt", { client_request_id: "client-1" }));
  store.applyEvent(runStarted("run-1", 2, { client_request_id: "client-1" }));
  store.applyEvent(
    userMessage("run-1", 3, "webui prompt", {
      message_id: "m7",
      message_ref: wireMessageRef("m7"),
    }),
  );
  store.applyEvent(token("run-1", 4, "reply"));
  store.applyEvent(runFinished("run-1", 5));
  store.flush();

  const users = allRows(store.getSnapshot()).filter((row) => row.kind === "user");
  assert.equal(users.length, 1, "forwarded echo upserts, never adds a second bubble");
  assert.equal(users[0].messageRef?.messageId, "m7", "forwarded echo attached the ref");

  // The bound ref anchors the next edit's truncation.
  store.applyEvent(rebasedEvent(6, "m7"));
  store.flush();
  assert.equal(allRows(store.getSnapshot()).length, 0, "rebase anchored on the bound ref");
});

test("rebased with a missing anchor signals divergence and flags a history refresh", () => {
  let divergences = 0;
  const store = createTranscriptStore({
    onDivergence: () => {
      divergences += 1;
    },
  });
  // Old-desktop shape: user_message without message_ref, so the settled turn
  // has no persisted identity.
  store.applyEvent(userMessage("run-1", 1, "v1"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "reply-1"));
  store.applyEvent(runFinished("run-1", 4));
  store.applyEvent(rebasedEvent(5, "m1"));
  store.flush();

  assert.equal(divergences, 1, "anchor miss must not stay silent");
  assert.equal(store.getSnapshot().needsHistoryRefresh, true, "refresh loop armed");

  // A replay of the same missing anchor must not ping-pong resyncs.
  store.applyEvent({ ...rebasedEvent(5, "m1"), seq: 6 });
  store.flush();
  assert.equal(divergences, 1, "one resync per unique missing anchor");
});

test("rebase divergence: next history snapshot authoritatively drops stale edit versions", () => {
  const store = createTranscriptStore();
  // The pile-up state: two ref-less settled edit versions plus the rebased
  // events whose anchors were never bound (old desktop / lost bindings).
  store.applyEvent(userMessage("run-1", 1, "v1"));
  store.applyEvent(runStarted("run-1", 2));
  store.applyEvent(token("run-1", 3, "reply-1"));
  store.applyEvent(runFinished("run-1", 4));
  store.applyEvent(rebasedEvent(5, "m1"));
  store.applyEvent(userMessage("run-2", 6, "v2"));
  store.applyEvent(runStarted("run-2", 7));
  store.applyEvent(token("run-2", 8, "reply-2"));
  store.applyEvent(runFinished("run-2", 9));
  store.flush();

  const bubbles = allRows(store.getSnapshot()).filter((row) => row.kind === "user");
  assert.deepEqual(
    bubbles.map((row) => rowText(row)),
    ["v1", "v2"],
    "precondition: the bug state renders both versions",
  );

  // The quiet refresh (enrich) fires; the divergence forces it into an
  // authoritative replace that drops the deleted v1 suffix.
  store.applyHistorySnapshot(
    [
      { id: "hu:m2", kind: "user", text: "v2", attachments: [], messageRef: messageRef("m2") },
      { id: "ht:hu:m2>0", kind: "assistant", text: "reply-2 (persisted)", round: 1 },
    ],
    { mode: "enrich" },
  );
  store.flush();

  const snapshot = store.getSnapshot();
  const users = allRows(snapshot).filter((row) => row.kind === "user");
  assert.deepEqual(
    users.map((row) => rowText(row)),
    ["v2"],
    "server-deleted edit version dropped by the reconciling replace",
  );
  assert.equal(snapshot.needsHistoryRefresh, false, "divergence cleared after reconciliation");
});

test("ref-bearing replay converges regardless of history/replay arrival order", () => {
  const historyEntries = [
    { id: "hu:m3", kind: "user", text: "v3", attachments: [], messageRef: messageRef("m3") },
    { id: "ht:hu:m3>0", kind: "assistant", text: "reply-3", round: 1 },
  ];
  const replay = (store) => {
    let seq = 0;
    for (const [runId, messageId, text, base] of [
      ["run-1", "m1", "v1", null],
      ["run-2", "m2", "v2", "m1"],
      ["run-3", "m3", "v3", "m2"],
    ]) {
      if (base) {
        store.applyEvent(rebasedEvent(++seq, base));
      }
      store.applyEvent(runStarted(runId, ++seq));
      store.applyEvent(
        userMessage(runId, ++seq, text, { message_ref: wireMessageRef(messageId) }),
      );
      store.applyEvent(token(runId, ++seq, `reply to ${text}`));
      store.applyEvent(runFinished(runId, ++seq));
    }
  };

  // history first, replay after.
  const historyFirst = createTranscriptStore();
  historyFirst.applyHistorySnapshot(historyEntries, { mode: "replace" });
  replay(historyFirst);
  historyFirst.flush();
  assert.deepEqual(
    allRows(historyFirst.getSnapshot())
      .filter((row) => row.kind === "user")
      .map((row) => rowText(row)),
    ["v3"],
    "history-first converges to the final version",
  );

  // replay first, history after.
  const replayFirst = createTranscriptStore();
  replay(replayFirst);
  replayFirst.applyHistorySnapshot(historyEntries, { mode: "replace" });
  replayFirst.flush();
  assert.deepEqual(
    allRows(replayFirst.getSnapshot())
      .filter((row) => row.kind === "user")
      .map((row) => rowText(row)),
    ["v3"],
    "replay-first converges to the final version",
  );
});

test("manual compaction checkpoint stays a single card after the next exchange's history merge", () => {
  const { parseHistoryMessagesJson } = loader.loadModule("src/lib/chatUi.ts");
  const store = createTranscriptStore();

  // 手动压缩 run：无 user_message，只有 checkpoint token（gatewayBridgeEvents
  // 的 queueCheckpoint 形状）+ historyRequired 终态。
  store.applyEvent(runStarted("run-compact", 1));
  store.applyEvent({
    type: "token",
    conversation_id: "conv-1",
    run_id: "run-compact",
    seq: 2,
    text: "summary body",
    provider: "liveagent",
    model: "summary",
    api: "liveagent-compaction",
    checkpoint: {
      summaryId: "sum-1",
      segmentIndex: 1,
      coveredMessageCount: 4,
      timestamp: 1000,
      generatedBy: { providerId: "anthropic", model: "claude", promptVersion: "v1" },
      contextUsageTokens: 1234,
    },
  });
  store.applyEvent(
    runFinished("run-compact", 3, "completed", {
      content_complete: false,
      history_required: true,
      entries_json: "[]",
    }),
  );
  store.flush();
  assert.equal(
    allRows(store.getSnapshot()).filter((row) => row.kind === "checkpoint").length,
    1,
    "one checkpoint card right after compaction",
  );

  // 下一轮发送落定。
  store.applyEvent(runStarted("run-2", 4));
  store.applyEvent(userMessage("run-2", 5, "next prompt", { message_id: "user-2" }));
  store.applyEvent(token("run-2", 6, "reply"));
  store.applyEvent(runFinished("run-2", 7));
  store.flush();

  // 历史刷新把同一检查点（同 summaryId）并进折叠区：压缩 turn 无用户消息
  // 锚点、无法被对齐覆盖，其检查点副本必须在行构建层被内容身份去重。
  const historyEntries = parseHistoryMessagesJson(
    JSON.stringify([
      {
        role: "summary",
        id: "sum-1",
        content: "summary body",
        timestamp: 1000,
        summaryMeta: {
          coveredMessageCount: 4,
          generatedBy: { providerId: "anthropic", model: "claude", promptVersion: "v1" },
          stats: { sourceMessageCount: 4, contextTokensAfter: 1234 },
        },
      },
      { role: "user", id: "user-2", content: "next prompt", timestamp: 2000 },
      { role: "assistant", content: "reply", timestamp: 3000 },
    ]),
  );
  for (const mode of ["enrich", "replace"]) {
    store.applyHistorySnapshot(historyEntries, { mode });
    store.flush();
    const snapshot = store.getSnapshot();
    const checkpoints = allRows(snapshot).filter((row) => row.kind === "checkpoint");
    assert.equal(checkpoints.length, 1, `${mode}: duplicate checkpoint cards`);
    assert.equal(checkpoints[0].key, "checkpoint-sum-1", `${mode}: stable content-identity key`);
    assertUniqueKeys(snapshot);
  }
});

test("a compaction inside a streaming reply renders one assistant row with an inline seam", () => {
  const { parseHistoryMessagesJson } = loader.loadModule("src/lib/chatUi.ts");
  const store = createTranscriptStore();

  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(userMessage("run-1", 2, "do a lot", { message_id: "user-1" }));
  store.applyEvent(token("run-1", 3, "first half"));
  store.flush();
  const before = store.getSnapshot();
  const liveRowBefore = allRows(before).at(-1);
  assert.equal(liveRowBefore.kind, "assistant");

  // 运行中压缩：checkpoint token 落在同一 run 内，之后继续流式。
  store.applyEvent({
    type: "token",
    conversation_id: "conv-1",
    run_id: "run-1",
    seq: 4,
    text: "summary body",
    provider: "liveagent",
    model: "summary",
    api: "liveagent-compaction",
    checkpoint: {
      summaryId: "sum-mid",
      segmentIndex: 1,
      coveredMessageCount: 9,
      timestamp: 1000,
      generatedBy: { providerId: "anthropic", model: "claude", promptVersion: "v1" },
      contextUsageTokens: 4321,
    },
  });
  store.applyEvent(token("run-1", 5, "second half", { round: 2 }));
  store.flush();

  const mid = store.getSnapshot();
  const midRows = allRows(mid);
  assert.deepEqual(
    midRows.map((row) => row.kind),
    ["user", "assistant"],
    "no standalone checkpoint card and no second assistant row mid-run",
  );
  const liveRow = midRows[1];
  assert.equal(liveRow.key, liveRowBefore.key, "the live assistant row keeps its identity");
  assert.deepEqual(
    liveRow.rounds.map((round) => Boolean(round.checkpoint)),
    [false, true, false],
  );
  assert.equal(liveRow.rounds[1].checkpoint.summaryId, "sum-mid");
  assert.equal(liveRow.rounds[1].checkpoint.contextUsageTokens, 4321);
  assertUniqueKeys(mid);

  store.applyEvent(runFinished("run-1", 6));
  store.flush();

  // 历史刷新后的形态：assistant → summary → assistant，同样缝合成一条。
  const historyEntries = parseHistoryMessagesJson(
    JSON.stringify([
      { role: "user", id: "user-1", content: "do a lot", timestamp: 500 },
      { role: "assistant", content: "first half", timestamp: 900 },
      {
        role: "summary",
        id: "sum-mid",
        content: "summary body",
        timestamp: 1000,
        summaryMeta: {
          coveredMessageCount: 9,
          generatedBy: { providerId: "anthropic", model: "claude", promptVersion: "v1" },
          stats: { sourceMessageCount: 9, contextTokensAfter: 4321 },
        },
      },
      { role: "assistant", content: "second half", timestamp: 1100 },
    ]),
  );
  store.applyHistorySnapshot(historyEntries, { mode: "replace" });
  store.flush();
  const settled = store.getSnapshot();
  const settledRows = allRows(settled);
  assert.deepEqual(
    settledRows.map((row) => row.kind),
    ["user", "assistant"],
  );
  assert.deepEqual(
    settledRows[1].rounds.map((round) => Boolean(round.checkpoint)),
    [false, true, false],
  );
  assertUniqueKeys(settled);
});

test("streaming into the newest of many turns updates it in place of the others", () => {
  const store = createTranscriptStore();
  let seq = 1;
  for (let index = 0; index < 50; index += 1) {
    store.applyEvent(runStarted(`run-${index}`, seq++));
    store.applyEvent(userMessage(`run-${index}`, seq++, `question ${index}`));
    store.applyEvent(token(`run-${index}`, seq++, `answer ${index}`));
    store.applyEvent(runFinished(`run-${index}`, seq++));
  }
  store.applyEvent(runStarted("run-live", seq++));
  store.applyEvent(userMessage("run-live", seq++, "live question"));
  store.flush();
  const before = store.getSnapshot();
  for (const piece of ["one ", "two ", "three"]) store.applyEvent(token("run-live", seq++, piece));
  store.flush();
  const after = store.getSnapshot();
  assert.equal(rowText(allRows(after).at(-1)), "one two three");
  // Every earlier row is the same object: only the live turn changed.
  const live = after.liveStartIndex;
  assert.ok(allRows(after).slice(0, live).every((row, index) => row === allRows(before)[index]));
  assert.equal(allRows(after).filter((row) => rowText(row) === "answer 7").length, 1);
  assertUniqueKeys(after);
});

test("the edit-resend stash is not changed by later streaming into the same turns", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(userMessage("run-1", 2, "hello", { message_ref: wireMessageRef("m1") }));
  store.applyEvent(token("run-1", 3, "first answer"));
  store.applyEvent(runFinished("run-1", 4));
  store.applyEvent(runStarted("run-2", 5));
  store.applyEvent(userMessage("run-2", 6, "second", { message_ref: wireMessageRef("m2", 1) }));
  // Several deltas: the store now writes turns into its private array.
  store.applyEvent(token("run-2", 7, "partial "));
  store.applyEvent(token("run-2", 8, "reply"));
  store.flush();
  const shown = allRows(store.getSnapshot()).map(rowText);

  store.addOptimisticUserEntry({
    clientRequestId: "client-1",
    text: "second, edited",
    baseMessageRef: messageRef("m2", 1),
  });
  store.flush();
  assert.ok(!allRows(store.getSnapshot()).some((row) => rowText(row) === "partial reply"));
  store.removeOptimisticUserEntry("client-1");

  assert.equal(store.restoreEditResendTranscript("client-1"), true);
  store.flush();
  assert.deepEqual(allRows(store.getSnapshot()).map(rowText), shown);
  store.applyEvent(token("run-2", 9, " more"));
  store.flush();
  assert.equal(rowText(allRows(store.getSnapshot()).at(-1)), "partial reply more");
});

// G9: a live failure carries the backend's classification, so the error row
// shows the same kind/status a history reload shows.
function errorRounds(store) {
  return allRows(store.getSnapshot())
    .filter((row) => row.kind === "assistant")
    .flatMap((row) => row.rounds)
    .filter((round) => round.meta?.stopReason === "error");
}

test("a failed run puts the backend's error_detail on the live error row", () => {
  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-1", 1));
  store.applyEvent(token("run-1", 2, "partial"));
  store.applyEvent(
    runFinished("run-1", 3, "failed", {
      message: "x509: certificate signed by unknown authority",
      error_detail: {
        kind: "unreachable",
        upstream_status: 0,
        provider_message: " handshake failed ",
        stage: "tls",
      },
    }),
  );
  store.flush();
  const [round] = errorRounds(store);
  assert.equal(round.meta.errorMessage, "x509: certificate signed by unknown authority");
  assert.deepEqual(round.meta.errorDetail, {
    kind: "unreachable",
    providerMessage: "handshake failed",
    stage: "tls",
  });
});

test("a desktop-relayed errorDetail reads the same; a failure without one stays plain", () => {
  const relayed = createTranscriptStore();
  relayed.applyEvent(runStarted("run-1", 1));
  relayed.applyEvent(
    runFinished("run-1", 2, "failed", {
      message: "401 Unauthorized",
      errorDetail: { kind: "invalid_api_key", upstreamStatus: 401 },
    }),
  );
  relayed.flush();
  assert.deepEqual(errorRounds(relayed)[0].meta.errorDetail, {
    kind: "invalid_api_key",
    upstreamStatus: 401,
  });

  const plain = createTranscriptStore();
  plain.applyEvent(runStarted("run-2", 1));
  plain.applyEvent(
    runFinished("run-2", 2, "failed", { message: "boom", error_detail: { stage: "dns" } }),
  );
  plain.flush();
  const [round] = errorRounds(plain);
  assert.equal(round.meta.errorMessage, "boom");
  assert.equal("errorDetail" in round.meta, false);
});

test("a failed run is recorded once for the diagnostics export", () => {
  const { installDiagnosticsCapture } = loader.loadModule(
    "@liveagent/ui/lib/diagnostics/recentErrors",
  );
  const { resetTurnFailureDedup } = loader.loadModule(
    "@liveagent/ui/lib/diagnostics/turnFailures",
  );
  const capture = installDiagnosticsCapture();
  resetTurnFailureDedup();
  const turnFailures = () => capture.errors().filter((entry) => entry.source === "turn");
  const before = turnFailures().length;

  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-recorded", 1));
  store.applyEvent({
    ...token("run-recorded", 2, "partial"),
    provider: "provider-a",
    model: "gpt-test",
  });
  const failed = runFinished("run-recorded", 3, "failed", {
    message: "dial tcp 10.0.0.8:8443: connect: connection refused",
    error_detail: { kind: "unreachable", stage: "connect" },
  });
  store.applyEvent(failed);
  store.flush();

  const recorded = turnFailures().slice(before);
  assert.equal(recorded.length, 1);
  const line = recorded[0].message;
  assert.match(line, /^surface=webui /);
  assert.match(line, /kind=unreachable/);
  assert.match(line, /stage=connect/);
  assert.match(line, /error=dial tcp /);

  // A replay of the same terminal (resubscribe) does not record the run again.
  const replay = createTranscriptStore();
  replay.applyEvent(runStarted("run-recorded", 1));
  replay.applyEvent(failed);
  replay.flush();
  assert.equal(turnFailures().length, before + 1);
  capture.dispose();
});

// A turn the desktop ran and failed arrives over the reliable ingress as a
// completed run: no error event, no failed run_finished. The failure is only in
// the run's final projection, and it still has to reach the diagnostics export.
test("a failed turn that only shows in the run's projection is recorded once", () => {
  const { installDiagnosticsCapture } = loader.loadModule(
    "@liveagent/ui/lib/diagnostics/recentErrors",
  );
  const { resetTurnFailureDedup } = loader.loadModule(
    "@liveagent/ui/lib/diagnostics/turnFailures",
  );
  const capture = installDiagnosticsCapture();
  resetTurnFailureDedup();
  const turnFailures = () => capture.errors().filter((entry) => entry.source === "turn");
  const before = turnFailures().length;
  const failedAt = Date.UTC(2026, 11, 1, 8, 0, 0);

  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-projected", 1));
  const snapshot = runContentSnapshot(
    "run-projected",
    2,
    1,
    [
      {
        id: "live-assistant-0-0",
        kind: "assistant",
        round: 0,
        text: "",
        meta: {
          stopReason: "error",
          errorMessage: "dial tcp 10.0.0.8:8443: connect: connection refused",
          errorDetail: { kind: "unreachable", stage: "connect" },
          provider: "p",
          model: "m",
        },
      },
    ],
    { at: failedAt },
  );
  store.applyEvent(snapshot);
  store.applyEvent(runFinished("run-projected", 3, "completed", { at: failedAt }));
  store.flush();

  const recorded = turnFailures().slice(before);
  assert.equal(recorded.length, 1);
  assert.match(recorded[0].message, /^surface=webui .*kind=unreachable stage=connect/);
  assert.match(recorded[0].message, /provider=p model=m/);
  // The record keeps the Gateway's time, not the time the page applied it.
  assert.equal(recorded[0].at, failedAt);

  // A reload replays the projection into a fresh store: still one record.
  const reloaded = createTranscriptStore();
  reloaded.applyEvent(runStarted("run-projected", 1));
  reloaded.applyEvent(snapshot);
  reloaded.flush();
  assert.equal(turnFailures().length, before + 1);
  capture.dispose();
});

test("a projection whose last round succeeded records nothing", () => {
  const { installDiagnosticsCapture } = loader.loadModule(
    "@liveagent/ui/lib/diagnostics/recentErrors",
  );
  const { resetTurnFailureDedup } = loader.loadModule(
    "@liveagent/ui/lib/diagnostics/turnFailures",
  );
  const capture = installDiagnosticsCapture();
  resetTurnFailureDedup();
  const count = () => capture.errors().filter((entry) => entry.source === "turn").length;
  const before = count();

  const store = createTranscriptStore();
  store.applyEvent(runStarted("run-ok", 1));
  store.applyEvent(
    runContentSnapshot("run-ok", 2, 1, [
      {
        id: "live-assistant-0-0",
        kind: "assistant",
        round: 0,
        text: "",
        meta: { stopReason: "error", errorMessage: "first attempt failed" },
      },
      {
        id: "live-assistant-1-0",
        kind: "assistant",
        round: 1,
        text: "done",
        meta: { stopReason: "stop", provider: "p", model: "m" },
      },
      { id: "live-assistant-1-1", kind: "assistant", round: 1, text: " and more" },
    ]),
  );
  store.applyEvent(runFinished("run-ok", 3, "completed"));
  store.flush();
  assert.equal(count(), before);
  capture.dispose();
});
