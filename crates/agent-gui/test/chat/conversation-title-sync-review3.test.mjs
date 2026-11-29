// Review (round 3) checks for the snapshot-mark ownership of the K-brain title write-back
// (src/pages/chat/runtime/conversationTitleSync.ts). Invariant under test: every
// Number.MAX_SAFE_INTEGER mark an attempt sets is lifted (summary.updatedAt or -1) by that
// attempt or by the attempt that claimed the mark after it, on every exit path, and the mark
// is never MAX while a loop waits for its next retry.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { createConversationTitleSyncRegistry, createKBrainTitleSyncAttempt } = loader.loadModule(
  "src/pages/chat/runtime/conversationTitleSync.ts",
);

const MAX = Number.MAX_SAFE_INTEGER;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function manualTimer() {
  const timers = [];
  return {
    timers,
    setTimeout: (callback, delayMs) => {
      const handle = { callback, delayMs, cleared: false };
      timers.push(handle);
      return handle;
    },
    clearTimeout: (handle) => {
      if (handle) handle.cleared = true;
    },
    now: () => 0,
    pending: () => timers.filter((handle) => !handle.cleared && !handle.fired),
    fireNext() {
      const handle = this.pending()[0];
      handle.fired = true;
      handle.callback();
    },
  };
}

function createSidebar(rows) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  return {
    peek: (id) => byId.get(id),
    upsertLocal: (row) => byId.set(row.id, row),
    remove: (id) => byId.delete(id),
  };
}

async function flush() {
  for (let i = 0; i < 10; i += 1) await new Promise((resolve) => setTimeout(resolve, 0));
}

function setup({ row = { id: "conv", title: "Fallback title", updatedAt: 1 }, title = "Generated", rename, running = false, readableFallbackTitle } = {}) {
  const sidebar = createSidebar(row ? [row] : []);
  const marks = [];
  const timer = manualTimer();
  const logs = [];
  const registry = createConversationTitleSyncRegistry({
    timer,
    log: (message) => logs.push(message),
  });
  const titlePromise = title instanceof Promise ? title : Promise.resolve(title);
  const attempt = createKBrainTitleSyncAttempt({
    conversationId: "conv",
    titlePromise,
    automaticTitles: ["Fallback title"],
    readableFallbackTitle,
    sidebarStore: sidebar,
    isConversationRunning: () => running,
    markLocalHistorySnapshotSynced: (id, updatedAt) => marks.push([id, updatedAt]),
    renameChatHistory: rename ?? (async (id, value) => ({ id, title: value, updatedAt: 7 })),
  });
  registry.schedule("conv", titlePromise, attempt);
  const lastMark = () => marks.at(-1)?.[1];
  const maxCount = () => marks.filter(([, value]) => value === MAX).length;
  const liftCount = () => marks.filter(([, value]) => value !== MAX).length;
  return { sidebar, marks, timer, registry, titlePromise, attempt, lastMark, maxCount, liftCount, logs };
}

const busy = () => Object.assign(new Error("session busy"), { status: 409 });

test("review3: success lifts the mark to summary.updatedAt", async () => {
  const s = setup();
  await flush();
  assert.deepEqual(s.marks, [["conv", MAX], ["conv", 7]]);
  assert.equal(s.registry.isActive("conv"), false);
});

test("review3: the mark is -1, never MAX, while a retryable failure waits; later success lifts again", async () => {
  let calls = 0;
  const s = setup({
    rename: async (id, value) => {
      calls += 1;
      if (calls < 3) throw busy();
      return { id, title: value, updatedAt: 9 };
    },
  });
  await flush();
  assert.equal(s.lastMark(), -1);
  assert.equal(s.timer.pending().length, 1, "waiting for the retry");
  s.timer.fireNext();
  await flush();
  assert.equal(s.lastMark(), -1, "still not MAX during the second wait");
  s.timer.fireNext();
  await flush();
  assert.equal(s.lastMark(), 9);
  assert.equal(s.maxCount(), 3);
  assert.equal(s.liftCount(), 3);
});

test("review3: non-retryable failure and the attempt cap both end with -1", async () => {
  const fatal = setup({ rename: async () => { throw Object.assign(new Error("bad"), { status: 400 }); } });
  await flush();
  assert.deepEqual(fatal.marks, [["conv", MAX], ["conv", -1]]);
  assert.equal(fatal.timer.pending().length, 0);

  const capped = setup({ rename: async () => { throw busy(); } });
  await flush();
  while (capped.timer.pending().length > 0) {
    capped.timer.fireNext();
    await flush();
  }
  assert.equal(capped.lastMark(), -1);
  assert.equal(capped.maxCount(), 16);
  assert.equal(capped.liftCount(), 16);
  assert.ok(capped.logs.includes("conversation title sync gave up"));
});

test("review3: paths that stop or wait before the PATCH never set MAX", async () => {
  const missing = setup({ row: null });
  const renamed = setup({ row: { id: "conv", title: "My own name", updatedAt: 1 } });
  const pending = setup({ row: { id: "conv", title: "Fallback title", updatedAt: 1, isPending: true } });
  const runningTurn = setup({ running: true });
  const noTitle = setup({ title: null });
  const title = deferred();
  const cancelledEarly = setup({ title: title.promise });
  cancelledEarly.registry.cancel("conv");
  title.resolve("Generated");
  await flush();
  for (const [name, s] of Object.entries({ missing, renamed, pending, runningTurn, noTitle, cancelledEarly })) {
    assert.equal(s.maxCount(), 0, `${name} set the MAX mark`);
  }
  assert.equal(pending.sidebar.peek("conv").title, "Generated", "the pending row shows the title");
  assert.equal(pending.timer.pending().length, 1);
  assert.equal(runningTurn.timer.pending().length, 1);
});

for (const [name, settle, rowGone, expected] of [
  ["answers, row kept", (patch) => patch.resolve(), false, 7],
  ["answers, row deleted", (patch) => patch.resolve(), true, -1],
  ["fails", (patch) => patch.reject(busy()), false, -1],
]) {
  test(`review3: cancelled while the PATCH is in flight (${name}) still lifts its own mark`, async () => {
    const patch = deferred();
    const started = deferred();
    const s = setup({
      rename: (id, value) => {
        started.resolve();
        return patch.promise.then(() => ({ id, title: value, updatedAt: 7 }));
      },
    });
    await started.promise;
    assert.equal(s.lastMark(), MAX);
    if (rowGone) s.sidebar.remove("conv");
    s.registry.cancel("conv");
    settle(patch);
    await flush();
    assert.equal(s.lastMark(), expected);
    assert.equal(s.timer.pending().length, 0, "a cancelled loop schedules nothing");
  });
}

test("review3: the readable fallback write follows the same lift rule", async () => {
  const s = setup({ title: null, readableFallbackTitle: "Readable fallback" });
  await flush();
  assert.deepEqual(s.marks, [["conv", MAX], ["conv", 7]]);
  assert.equal(s.sidebar.peek("conv").title, "Readable fallback");
});

test("review3: two superseded in-flight attempts and a third that never reaches its PATCH leave no MAX", async () => {
  const sidebar = createSidebar([{ id: "conv", title: "Fallback title", updatedAt: 1 }]);
  const marks = [];
  const registry = createConversationTitleSyncRegistry({ timer: manualTimer(), log: () => {} });
  const patches = [];
  const job = (title) => {
    const promise = Promise.resolve(title);
    registry.schedule(
      "conv",
      promise,
      createKBrainTitleSyncAttempt({
        conversationId: "conv",
        titlePromise: promise,
        automaticTitles: ["Fallback title", "A", "B"],
        sidebarStore: sidebar,
        isConversationRunning: () => false,
        markLocalHistorySnapshotSynced: (id, updatedAt) => marks.push([title, updatedAt]),
        renameChatHistory: (id, value) => {
          const patch = deferred();
          patches.push(patch);
          return patch.promise.then((updatedAt) => ({ id, title: value, updatedAt }));
        },
      }),
    );
  };
  job("A");
  await flush();
  job("B");
  await flush();
  assert.equal(patches.length, 2);
  // Job C yields nothing: it never claims the mark.
  job(null);
  await flush();
  // B (the owner) fails first, then A answers late.
  patches[1].reject(busy());
  await flush();
  patches[0].resolve(5);
  await flush();
  assert.deepEqual(marks, [["A", MAX], ["B", MAX], ["B", -1]]);
});
