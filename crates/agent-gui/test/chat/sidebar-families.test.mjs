// Sidebar families: child sessions grouped under their parent, family ordering, family-aware
// paging, folding and the children-first delete order.
import assert from "node:assert/strict";
import test from "node:test";

import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const families = loader.loadModule("@liveagent/ui/lib/sidebar/families.ts");
const normalizers = loader.loadModule("@liveagent/ui/lib/settings/normalizers.ts");
const settings = loader.loadModule("src/lib/settings/index.ts");

function conversation(id, overrides = {}) {
  return {
    id,
    title: id,
    providerId: "provider",
    model: "model",
    createdAt: 1,
    updatedAt: overrides.updatedAt ?? 1,
    ...overrides,
  };
}

const rowsOf = (items, collapsed = []) =>
  families
    .flattenSidebarFamilies(families.buildSidebarFamilies(items), collapsed)
    .map((row) => `${"  ".repeat(row.depth)}${row.item.id}`);

test("children sit under their parent, newest child first", () => {
  const items = [
    conversation("root", { updatedAt: 10 }),
    conversation("old-child", { parentId: "root", updatedAt: 11 }),
    conversation("new-child", { parentId: "root", updatedAt: 12 }),
    conversation("other", { updatedAt: 5 }),
  ];
  assert.deepEqual(rowsOf(items), ["root", "  new-child", "  old-child", "other"]);
});

test("three levels nest and deeper rows show at the third level", () => {
  const items = [
    conversation("a", { updatedAt: 1 }),
    conversation("b", { parentId: "a", updatedAt: 1 }),
    conversation("c", { parentId: "b", updatedAt: 1 }),
    conversation("d", { parentId: "c", updatedAt: 1 }),
  ];
  const rows = families.flattenSidebarFamilies(families.buildSidebarFamilies(items), []);
  assert.deepEqual(
    rows.map((row) => [row.item.id, row.depth]),
    [
      ["a", 0],
      ["b", 1],
      ["c", 2],
      ["d", 2],
    ],
  );
  assert.equal(rows[0].hasChildren, true);
  assert.equal(rows[3].hasChildren, false);
});

test("a child whose parent is not listed becomes a root marked parentMissing", () => {
  const built = families.buildSidebarFamilies([
    conversation("orphan", { parentId: "gone", updatedAt: 3 }),
    conversation("orphan-child", { parentId: "orphan", updatedAt: 2 }),
    conversation("plain", { updatedAt: 1 }),
  ]);
  const rows = families.flattenSidebarFamilies(built, []);
  assert.deepEqual(
    rows.map((row) => [row.item.id, row.depth, row.parentMissing]),
    [
      ["orphan", 0, true],
      ["orphan-child", 1, false],
      ["plain", 0, false],
    ],
  );
});

test("a parent cycle still lists every conversation once", () => {
  const rows = rowsOf([
    conversation("x", { parentId: "y", updatedAt: 2 }),
    conversation("y", { parentId: "x", updatedAt: 1 }),
  ]);
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((row) => row.trim()).sort(), ["x", "y"]);
});

test("families sort by the root's pin, then the newest activity in the family, then root id", () => {
  const items = [
    conversation("quiet-root", { updatedAt: 1 }),
    conversation("busy-child", { parentId: "quiet-root", updatedAt: 100 }),
    conversation("middle", { updatedAt: 50 }),
    conversation("pinned", { isPinned: true, pinnedAt: 1, updatedAt: 0 }),
    // A pinned child does not pin its family.
    conversation("tie-b", { updatedAt: 20 }),
    conversation("pinned-child", { parentId: "tie-b", isPinned: true, pinnedAt: 9 }),
    conversation("tie-a", { updatedAt: 20 }),
  ];
  const roots = families.buildSidebarFamilies(items).map((family) => family.root.item.id);
  assert.deepEqual(roots, ["pinned", "quiet-root", "middle", "tie-a", "tie-b"]);
});

test("paging counts families and never splits one", () => {
  const items = [
    conversation("a", { updatedAt: 30 }),
    conversation("a1", { parentId: "a", updatedAt: 29 }),
    conversation("a2", { parentId: "a", updatedAt: 28 }),
    conversation("b", { updatedAt: 20 }),
    conversation("c", { updatedAt: 10 }),
  ];
  const sliced = families.sliceSidebarFamilies(families.buildSidebarFamilies(items), 2);
  assert.deepEqual(
    families.flattenSidebarFamilies(sliced, []).map((row) => row.item.id),
    ["a", "a1", "a2", "b"],
  );
  assert.equal(families.sliceSidebarFamilies(families.buildSidebarFamilies(items), 0).length, 0);
});

test("a collapsed parent hides its whole subtree", () => {
  const items = [
    conversation("a", { updatedAt: 3 }),
    conversation("b", { parentId: "a", updatedAt: 2 }),
    conversation("c", { parentId: "b", updatedAt: 1 }),
  ];
  assert.deepEqual(rowsOf(items, ["b"]), ["a", "  b"]);
  assert.deepEqual(rowsOf(items, new Set(["a"])), ["a"]);
  const [row] = families.flattenSidebarFamilies(families.buildSidebarFamilies(items), ["a"]);
  assert.equal(row.collapsed, true);
  // A collapsed ID on a row without children has no effect.
  const leaf = families
    .flattenSidebarFamilies(families.buildSidebarFamilies(items), ["c"])
    .find((entry) => entry.item.id === "c");
  assert.equal(leaf.collapsed, false);
});

test("descendantsOf lists every descendant, nearest first", () => {
  const items = [
    conversation("a"),
    conversation("b", { parentId: "a" }),
    conversation("c", { parentId: "b" }),
    conversation("d", { parentId: "a" }),
    conversation("e"),
  ];
  assert.deepEqual(
    families.descendantsOf(items, "a").map((item) => item.id),
    ["b", "d", "c"],
  );
  assert.deepEqual(families.descendantsOf(items, "e"), []);
});

test("deleteOrder deletes children before parents without duplicates", () => {
  const items = [
    conversation("a"),
    conversation("b", { parentId: "a" }),
    conversation("c", { parentId: "b" }),
    conversation("d", { parentId: "a" }),
    conversation("e"),
  ];
  const order = families.deleteOrder(items, ["a", "b", "e"]);
  assert.equal(new Set(order).size, order.length);
  assert.deepEqual([...order].sort(), ["a", "b", "c", "d", "e"]);
  const index = (id) => order.indexOf(id);
  assert.ok(index("c") < index("b"));
  assert.ok(index("b") < index("a"));
  assert.ok(index("d") < index("a"));
});

test("collapsed families normalize to unique trimmed IDs", () => {
  assert.deepEqual(normalizers.normalizeCollapsedFamilies([" a ", "a", "", 3, "b"]), ["a", "b"]);
  assert.deepEqual(normalizers.normalizeCollapsedFamilies("a"), []);
  assert.deepEqual(normalizers.normalizeChatSidebarSettings({ recentCollapsed: true }), {
    projectsCollapsed: false,
    recentCollapsed: true,
    collapsedFamilies: [],
  });
  const normalized = settings.normalizeCustomSettings(
    { chatSidebar: { collapsedFamilies: ["x", "x"] } },
    [],
  );
  assert.deepEqual(normalized.chatSidebar.collapsedFamilies, ["x"]);
});
