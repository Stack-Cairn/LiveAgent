// Deleting a conversation that has child sessions: the three-way dialog, the children-first
// order, stopping a running child first, and stopping part way with a report.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/components/IconSet": new Proxy({}, { get: () => () => null }),
    "@liveagent/ui/i18n/index": { useLocale: () => ({ t: (key) => key }) },
  },
});
const { React, act, createRoot } = env;
const { useSidebarFamilyDelete } = env.loadModule(
  "@liveagent/ui/components/chat/ChatHistorySidebarFamilyDelete.tsx",
);

const conversation = (id, parentId) => ({
  id, title: `title-${id}`, providerId: "p", model: "m", createdAt: 1, updatedAt: 1,
  ...(parentId ? { parentId } : {}),
});

function mountHook({ items, running = new Set(), stop, deleteResult } = {}) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  const calls = { deleted: [], stopped: [] };
  const hook = {};
  function Harness() {
    Object.assign(hook, useSidebarFamilyDelete({
      items,
      isRunning: (id) => running.has(id),
      deleteConversations: async (ids) => {
        calls.deleted.push([...ids]);
        const ok = deleteResult ? deleteResult(ids[0]) : true;
        return { deletedIds: ok ? [...ids] : [], failedIds: ok ? [] : [...ids], skippedIds: [] };
      },
      stopConversation: stop
        ? async (id) => {
            calls.stopped.push(id);
            const stopped = await stop(id);
            if (stopped) running.delete(id);
            return stopped;
          }
        : undefined,
    }));
    return hook.dialog ?? null;
  }
  act(() => root.render(React.createElement(Harness)));
  return {
    hook, calls,
    async cleanup() {
      await act(async () => root.unmount());
      container.remove();
    },
  };
}

const button = (label) =>
  [...document.querySelectorAll("button")].find((element) => element.textContent === label);

async function click(label) {
  const element = button(label);
  assert.ok(element, `${label} is offered`);
  await act(async () => element.click());
}

async function settle() {
  await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

const family = [conversation("parent"), conversation("child", "parent"), conversation("grandchild", "child")];

test("a conversation without children keeps the inline confirmation", async () => {
  const mounted = mountHook({ items: [conversation("alone"), ...family] });
  try {
    let handled;
    await act(async () => {
      handled = mounted.hook.request("alone", () => assert.fail("nothing is deleted yet"));
    });
    assert.equal(handled, false);
    assert.equal(document.querySelector('[role="alertdialog"]'), null);
    assert.equal(mounted.hook.descendantCount(["parent"]), 2);
    assert.equal(mounted.hook.descendantCount(["parent", "child"]), 1, "selected rows are not counted twice");
  } finally {
    await mounted.cleanup();
  }
});

test("the dialog offers three choices; only-this deletes just the parent", async () => {
  const mounted = mountHook({ items: family });
  try {
    const onlyThis = [];
    let handled;
    await act(async () => {
      handled = mounted.hook.request("parent", (id) => onlyThis.push(id));
    });
    assert.equal(handled, true);
    assert.ok(button("chat.childSessions.delete.onlyThis"));
    assert.ok(button("chat.childSessions.delete.withChildren"));
    assert.ok(button("chat.childSessions.delete.cancel"));
    await click("chat.childSessions.delete.onlyThis");
    await settle();
    assert.deepEqual(onlyThis, ["parent"]);
    assert.deepEqual(mounted.calls.deleted, [], "children stay");
  } finally {
    await mounted.cleanup();
  }
});

test("cancel deletes nothing", async () => {
  const mounted = mountHook({ items: family });
  try {
    await act(async () => {
      mounted.hook.request("parent", () => assert.fail("cancel must not delete"));
    });
    await click("chat.childSessions.delete.cancel");
    await settle();
    assert.deepEqual(mounted.calls.deleted, []);
    assert.equal(document.querySelector('[role="alertdialog"]'), null);
  } finally {
    await mounted.cleanup();
  }
});

test("deleting with children goes children first, one at a time", async () => {
  const mounted = mountHook({ items: family });
  try {
    await act(async () => {
      mounted.hook.request("parent", () => assert.fail("not the only-this path"));
    });
    await click("chat.childSessions.delete.withChildren");
    await settle();
    assert.deepEqual(mounted.calls.deleted, [["grandchild"], ["child"], ["parent"]]);
  } finally {
    await mounted.cleanup();
  }
});

test("a running child is stopped before it is deleted", async () => {
  const mounted = mountHook({
    items: family,
    running: new Set(["grandchild"]),
    stop: async () => true,
  });
  try {
    let result;
    await act(async () => {
      result = await mounted.hook.deleteWithChildren(["parent"]);
    });
    assert.deepEqual(mounted.calls.stopped, ["grandchild"]);
    assert.deepEqual(result.deletedIds, ["grandchild", "child", "parent"]);
  } finally {
    await mounted.cleanup();
  }
});

test("a child that cannot be stopped ends the run and reports what is left", async () => {
  const items = [
    conversation("parent"),
    conversation("first", "parent"),
    conversation("stuck", "parent"),
  ];
  const mounted = mountHook({ items, running: new Set(["stuck"]), stop: async () => false });
  try {
    let result;
    await act(async () => {
      result = await mounted.hook.deleteWithChildren(["parent"]);
    });
    assert.deepEqual(mounted.calls.deleted, [["first"]], "the parent is never deleted");
    assert.deepEqual(result.deletedIds, ["first"]);
    assert.deepEqual(result.failedIds, ["stuck"]);
    assert.deepEqual(result.skippedIds, ["parent"]);
    const report = document.querySelector('[role="alertdialog"]');
    assert.ok(report, "the interruption is reported");
    assert.match(report.textContent, /chat\.childSessions\.delete\.interruptedTitle/);
    assert.match(report.textContent, /chat\.childSessions\.delete\.stopFailed/);
    await click("chat.childSessions.delete.ok");
  } finally {
    await mounted.cleanup();
  }
});

test("without a stop callback a running child stops the delete too", async () => {
  const mounted = mountHook({ items: family, running: new Set(["grandchild"]) });
  try {
    let result;
    await act(async () => {
      result = await mounted.hook.deleteWithChildren(["parent"]);
    });
    assert.deepEqual(mounted.calls.deleted, []);
    assert.deepEqual(result.failedIds, ["grandchild"]);
    assert.deepEqual(result.skippedIds, ["child", "parent"]);
  } finally {
    await mounted.cleanup();
  }
});

test("a failed delete stops before the parent", async () => {
  const mounted = mountHook({ items: family, deleteResult: (id) => id !== "child" });
  try {
    let result;
    await act(async () => {
      result = await mounted.hook.deleteWithChildren(["parent"]);
    });
    assert.deepEqual(mounted.calls.deleted, [["grandchild"], ["child"]]);
    assert.deepEqual(result.deletedIds, ["grandchild"]);
    assert.deepEqual(result.failedIds, ["child"]);
    assert.deepEqual(result.skippedIds, ["parent"]);
    assert.match(document.querySelector('[role="alertdialog"]').textContent, /interrupted/);
  } finally {
    await mounted.cleanup();
  }
});

test("bulk delete counts the children of every selected parent once", async () => {
  const items = [
    conversation("a"), conversation("a1", "a"), conversation("a2", "a"),
    conversation("b"), conversation("b1", "b"),
  ];
  const mounted = mountHook({ items });
  try {
    assert.equal(mounted.hook.descendantCount(["a", "b"]), 3);
    assert.equal(mounted.hook.descendantCount(["a", "a1", "b"]), 2);
    let choice;
    await act(async () => {
      choice = mounted.hook.choose(["a", "b"]);
    });
    assert.ok(button("chat.childSessions.delete.onlySelected"), "bulk wording");
    await click("chat.childSessions.delete.withChildren");
    assert.equal(await choice, "withChildren");
    let result;
    await act(async () => {
      result = await mounted.hook.deleteWithChildren(["a", "b"]);
    });
    assert.deepEqual(result.deletedIds, ["a1", "a2", "b1", "a", "b"]);
  } finally {
    await mounted.cleanup();
  }
});
