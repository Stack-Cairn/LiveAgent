import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const {
  compareMentionConversationRecency,
  mentionableSidebarConversations,
  mentionConversationMatchesQuery,
  mergeConversationSearch,
  scopeMentionConversations,
} = createTsModuleLoader().loadModule("@liveagent/ui/lib/chat/mentionConversationScope");

const ids = (conversations) => conversations.map((conversation) => conversation.id);

test("mention scope keeps only other conversations of the current workspace, newest first", () => {
  const scoped = scopeMentionConversations(
    [
      { id: "old", title: "Old", cwd: "/repo/a", updatedAt: 10 },
      { id: "other-workspace", title: "Other", cwd: "/repo/b", updatedAt: 90 },
      { id: "current", title: "Current", cwd: "/repo/a", updatedAt: 80 },
      { id: "new", title: "New", cwd: "/repo/a", updatedAt: 30 },
      { id: "no-workspace", title: "Global", updatedAt: 70 },
      { id: "middle", title: "Middle", cwd: "/repo/a/", updatedAt: 20 },
    ],
    { currentConversationId: "current", currentWorkdir: "/repo/a" },
  );

  assert.deepEqual(ids(scoped), ["new", "middle", "old"]);
  assert.equal(scoped[0].title, "New");
});

test("mention scope compares Windows workspace paths without case or separator differences", () => {
  const scoped = scopeMentionConversations(
    [
      { id: "backslash", cwd: "D:\\Projects\\App", updatedAt: 1 },
      { id: "lowercase", cwd: "d:/projects/app/", updatedAt: 2 },
      { id: "extended", cwd: "\\\\?\\D:\\Projects\\App", updatedAt: 3 },
      { id: "sibling", cwd: "D:\\Projects\\App2", updatedAt: 4 },
    ],
    { currentConversationId: "current", currentWorkdir: "D:/Projects/App" },
  );

  assert.deepEqual(ids(scoped), ["extended", "lowercase", "backslash"]);
});

test("mention scope keeps POSIX workspace paths case sensitive", () => {
  const scoped = scopeMentionConversations(
    [
      { id: "exact", cwd: "/repo/App", updatedAt: 1 },
      { id: "other-case", cwd: "/repo/app", updatedAt: 2 },
    ],
    { currentWorkdir: "/repo/App" },
  );

  assert.deepEqual(ids(scoped), ["exact"]);
});

test("mention scope offers nothing when the current conversation has no workspace", () => {
  const conversations = [
    { id: "a", cwd: "/repo/a", updatedAt: 1 },
    { id: "global", updatedAt: 2 },
  ];

  assert.deepEqual(scopeMentionConversations(conversations, { currentWorkdir: "" }), []);
  assert.deepEqual(scopeMentionConversations(conversations, { currentWorkdir: "   " }), []);
  assert.deepEqual(scopeMentionConversations(conversations, {}), []);
});

test("mention scope does not reorder the caller's array", () => {
  const conversations = [
    { id: "old", cwd: "/repo/a", updatedAt: 1 },
    { id: "new", cwd: "/repo/a", updatedAt: 2 },
  ];

  scopeMentionConversations(conversations, { currentWorkdir: "/repo/a" });

  assert.deepEqual(ids(conversations), ["old", "new"]);
});

test("mention recency order puts missing timestamps last and breaks ties by id", () => {
  const input = [
    { id: "b-tie", updatedAt: 5 },
    { id: "missing-b" },
    { id: "newest", updatedAt: 9 },
    { id: "nan", updatedAt: Number.NaN },
    { id: "a-tie", updatedAt: 5 },
    { id: "missing-a" },
  ];
  const expected = ["newest", "a-tie", "b-tie", "missing-a", "missing-b", "nan"];

  assert.deepEqual(ids([...input].sort(compareMentionConversationRecency)), expected);
  // The result must not depend on the order each host supplies.
  assert.deepEqual(ids([...input].reverse().sort(compareMentionConversationRecency)), expected);
});

test("keyword candidates merge server matches with the local list, newest first", () => {
  const server = [
    { id: "b", title: "B", updatedAt: 2, searchPreview: "match in b" },
    { id: "d", title: "D", updatedAt: 4, searchPreview: "match in d" },
  ];
  const local = [
    { id: "a", title: "A", updatedAt: 1 },
    { id: "b", title: "B", updatedAt: 2 },
    { id: "c", title: "C", updatedAt: 3 },
  ];
  const merged = mergeConversationSearch(server, local);
  assert.deepEqual(ids(merged), ["d", "c", "b", "a"]);
  // A conversation in both keeps the server entry with its preview.
  assert.equal(merged.find((conversation) => conversation.id === "b").searchPreview, "match in b");
});

test("keyword filter ignores the shared workspace path and the conversation id", () => {
  const workdir = "D:\\Projects\\Web\\LiveAgent";
  const local = [
    { id: "web-1", title: "Fix login", cwd: workdir, updatedAt: 3 },
    { id: "web-2", title: "Release notes", cwd: workdir, updatedAt: 2 },
  ];
  assert.equal(mentionConversationMatchesQuery(local[0], "web"), false);
  assert.equal(mentionConversationMatchesQuery(local[0], "live"), false);
  assert.deepEqual(ids(mergeConversationSearch([], local, "web")), []);
});

test("keyword filter matches title and search preview, case-insensitively", () => {
  assert.equal(mentionConversationMatchesQuery({ title: "Checkout WebSocket" }, "websocket"), true);
  assert.equal(mentionConversationMatchesQuery({ title: "checkout" }, "  CHECK "), true);
  assert.equal(
    mentionConversationMatchesQuery({ title: "Other", searchPreview: "Socket drops" }, "socket"),
    true,
  );
  assert.equal(mentionConversationMatchesQuery({ title: "Other" }, "socket"), false);
  assert.equal(mentionConversationMatchesQuery({ title: "Other" }, "   "), true);
});

test("keyword candidates keep server hits whose title lacks the query, newest first", () => {
  const workdir = "/home/dev/web/shop";
  const server = [
    { id: "old-hit", title: "Checkout reconnect", cwd: workdir, updatedAt: 1, searchPreview: "x" },
    { id: "both", title: "Web tweaks", cwd: workdir, updatedAt: 5, searchPreview: "from server" },
  ];
  const local = [
    { id: "recent", title: "Recent task", cwd: workdir, updatedAt: 9 },
    { id: "both", title: "Web tweaks", cwd: workdir, updatedAt: 5 },
    { id: "title-hit", title: "web layout", cwd: workdir, updatedAt: 3 },
  ];
  const merged = mergeConversationSearch(server, local, "web");
  assert.deepEqual(ids(merged), ["both", "title-hit", "old-hit"]);
  assert.equal(merged[0].searchPreview, "from server");
});

test("sidebar rows become mention candidates without pending rows or extra fields", () => {
  const rows = [
    { id: "a", title: "A", cwd: "/w", updatedAt: 1, messageCount: 2, providerId: "p" },
    { id: "pending", title: "New", cwd: "/w", updatedAt: 2, isPending: true, providerId: "p" },
  ];
  assert.deepEqual(mentionableSidebarConversations(rows), [
    { id: "a", title: "A", cwd: "/w", updatedAt: 1, messageCount: 2 },
  ]);
});
