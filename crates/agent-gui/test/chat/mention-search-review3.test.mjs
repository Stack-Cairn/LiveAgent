// Review (round 3) checks for the "@ → 会话" keyword filter and merge
// (crates/agent-ui/src/lib/chat/mentionConversationScope.ts mentionConversationMatchesQuery /
// mergeConversationSearch, used by crates/agent-ui/src/components/chat/MentionComposer.tsx).
// These pass on the reviewed tree; they pin the behaviour the round-2 fix settled on:
// local candidates match on title and search preview only (case-insensitive), server hits
// are kept unconditionally, a conversation in both keeps the server entry, newest first.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const noop = () => {};
const EmptyIcon = () => null;
const stableLocale = { locale: "en-US", t: (key) => key };
const emptyIcons = new Proxy(
  {},
  {
    get: (_target, key) =>
      key === "__esModule" ? true : String(key).endsWith("_SVG_MARKUP") ? "<svg></svg>" : EmptyIcon,
  },
);

const WORKDIR = "/home/dev/web/shop";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function placeCaretAtEnd(editor) {
  const range = document.createRange();
  range.setStart(editor.firstChild, editor.firstChild.textContent.length);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

async function mountComposer({ rows, searchConversations }) {
  const env = await createDomTestEnv({
    mocks: {
      "@liveagent/ui/i18n/index": { useLocale: () => stableLocale },
      "@liveagent/ui/components/IconSet": emptyIcons,
    },
  });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.Range.prototype.getClientRects = () => [];
  window.Range.prototype.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
  });
  document.execCommand = () => true;
  const { MentionComposer } = env.loadModule("@liveagent/ui/components/chat/MentionComposer.tsx");
  const { scopeMentionConversations } = env.loadModule(
    "@liveagent/ui/lib/chat/mentionConversationScope.ts",
  );
  const conversations = scopeMentionConversations(rows, {
    currentConversationId: "current",
    currentWorkdir: WORKDIR,
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = env.createRoot(host);
  await env.act(async () =>
    root.render(
      env.React.createElement(MentionComposer, {
        workdir: "",
        enabledSkills: [],
        conversations,
        searchConversations,
        conversationMentionsEnabled: true,
        currentConversationId: "current",
        mentionApps: [],
        onSend: noop,
      }),
    ),
  );
  const editor = host.querySelector('[role="textbox"]');
  const wait = (ms) => env.act(async () => new Promise((resolve) => setTimeout(resolve, ms)));
  const setText = async (value) => {
    await env.act(async () => {
      editor.focus();
      editor.textContent = value;
      placeCaretAtEnd(editor);
      editor.dispatchEvent(new window.Event("input", { bubbles: true }));
    });
  };
  const typeText = async (value) => {
    await setText(value);
    await wait(250);
  };
  const options = () =>
    [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent ?? "");
  const popupText = () => document.body.textContent ?? "";
  await typeText("@");
  const category = [...document.querySelectorAll('[role="option"]')].find((node) =>
    (node.textContent ?? "").includes("chat.composer.conversations"),
  );
  assert.ok(category, `the conversation category is offered (options: ${options().join(" | ")})`);
  await env.act(async () => {
    category.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
  });
  await wait(50);
  const close = async () => {
    await env.act(async () => root.unmount());
    host.remove();
    env.cleanup?.();
  };
  return { env, typeText, setText, wait, options, popupText, close };
}

const row = (id, title, updatedAt, extra = {}) => ({ id, title, cwd: WORKDIR, updatedAt, ...extra });

test("review3: title-only, server-only and both-side hits are merged newest first, the server entry wins", async () => {
  const rows = [
    row("title-hit", "Fix Checkout Button", 30),
    row("both-hit", "checkout retry", 20),
    row("no-hit", "Release notes", 40),
    row("untitled", "", 50),
  ];
  const queries = [];
  const composer = await mountComposer({
    rows,
    searchConversations: async (query) => {
      queries.push(query);
      return [
        { id: "server-only", title: "Payments", cwd: WORKDIR, updatedAt: 10, searchPreview: "…the checkout total…" },
        { id: "both-hit", title: "checkout retry", cwd: WORKDIR, updatedAt: 20, searchPreview: "server preview" },
      ];
    },
  });
  try {
    await composer.typeText("@CheckOut");
    assert.equal(queries.at(-1), "CheckOut", "the server receives the query as typed (trimmed)");
    const listed = composer.options();
    assert.equal(listed.length, 3, `listed: ${listed.join(" | ")}`);
    assert.ok(listed[0].includes("Fix Checkout Button"), "uppercase query matches mixed-case title");
    assert.ok(listed[1].includes("checkout retry") && listed[1].includes("server preview"));
    assert.ok(listed[2].includes("Payments") && listed[2].includes("the checkout total"));
    assert.ok(!listed.some((text) => text.includes("Release notes")));
  } finally {
    await composer.close();
  }
});

test("review3: no hit shows the empty label; a failed search keeps local title hits and shows the error only without them", async () => {
  let fail = false;
  const composer = await mountComposer({
    rows: [row("a", "Deploy pipeline", 2), row("b", "Docs cleanup", 1)],
    searchConversations: async () => {
      if (fail) throw new Error("offline");
      return [];
    },
  });
  try {
    await composer.typeText("@zzz");
    assert.deepEqual(composer.options(), []);
    assert.ok(composer.popupText().includes("chat.composer.noMatchingConversations"));

    fail = true;
    await composer.typeText("@deploy");
    const listed = composer.options();
    assert.equal(listed.length, 1);
    assert.ok(listed[0].includes("Deploy pipeline"), "local title hit survives a failed search");
    assert.ok(!composer.popupText().includes("chat.composer.conversationSearchFailed"));

    await composer.typeText("@qqq");
    assert.deepEqual(composer.options(), []);
    assert.ok(composer.popupText().includes("chat.composer.conversationSearchFailed"));
    assert.ok(!composer.popupText().includes("chat.composer.noMatchingConversations"));
  } finally {
    await composer.close();
  }
});

test("review3: a late answer for an older keyword does not replace the newer keyword's hits", async () => {
  const pending = new Map();
  const composer = await mountComposer({
    rows: [],
    searchConversations: (query) => {
      const answer = deferred();
      pending.set(query, answer);
      return answer.promise;
    },
  });
  try {
    await composer.typeText("@ab");
    await composer.typeText("@abc");
    assert.deepEqual([...pending.keys()], ["ab", "abc"]);
    await composer.env.act(async () => {
      pending.get("abc").resolve([{ id: "new", title: "Newer keyword hit", cwd: WORKDIR, updatedAt: 1 }]);
    });
    await composer.env.act(async () => {
      pending.get("ab").resolve([{ id: "old", title: "Older keyword hit", cwd: WORKDIR, updatedAt: 9 }]);
    });
    await composer.wait(10);
    const listed = composer.options();
    assert.equal(listed.length, 1, `listed: ${listed.join(" | ")}`);
    assert.ok(listed[0].includes("Newer keyword hit"));
  } finally {
    await composer.close();
  }
});

test("review3: mergeConversationSearch normalizes inside, tolerates missing fields and regex metacharacters", () => {
  const loader = createTsModuleLoader();
  const { mergeConversationSearch, mentionConversationMatchesQuery } = loader.loadModule(
    "@liveagent/ui/lib/chat/mentionConversationScope.ts",
  );
  const local = [
    { id: "a", title: "C++ (parser) [WIP]", updatedAt: 3 },
    { id: "b", title: null, updatedAt: 2 },
    { id: "c", title: "Other", updatedAt: 1, searchPreview: undefined },
  ];
  // Empty and whitespace-only queries keep the whole local list.
  assert.deepEqual(mergeConversationSearch([], local, "").map((c) => c.id), ["a", "b", "c"]);
  assert.deepEqual(mergeConversationSearch([], local, "   ").map((c) => c.id), ["a", "b", "c"]);
  // Upper-case and untrimmed queries are normalized by the function itself.
  assert.deepEqual(mergeConversationSearch([], local, "  C++ (PARSER) [wip] ").map((c) => c.id), ["a"]);
  assert.equal(mentionConversationMatchesQuery({ title: null, searchPreview: null }, "x"), false);
  // cwd and id no longer match.
  assert.equal(
    mentionConversationMatchesQuery({ id: "shop-1", title: "T", cwd: "/home/dev/web/shop" }, "shop"),
    false,
  );
});
