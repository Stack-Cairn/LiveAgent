// Sidebar 会话家族：子会话缩进显示在父会话下面。纯函数，桌面端与 WebUI 共用。
// 搜索结果和 @ 会话菜单不走这里，继续用扁平的 compareSidebarConversations。

import { compareSidebarConversations } from "./reconcile";
import type { SidebarConversation } from "./types";

/** Display levels: a root, its children and their children. Deeper rows show at the last level. */
const SIDEBAR_FAMILY_MAX_LEVELS = 3;

type SidebarFamilyNode<T extends SidebarConversation = SidebarConversation> = {
  item: T;
  /** Display depth: 0 for the root, capped at SIDEBAR_FAMILY_MAX_LEVELS - 1. */
  depth: number;
  /** Children sorted newest first. */
  children: SidebarFamilyNode<T>[];
};

export type SidebarFamily<T extends SidebarConversation = SidebarConversation> = {
  root: SidebarFamilyNode<T>;
  /** The root has a parent that is not in the list (another page, archived or deleted). */
  parentMissing: boolean;
  /** Newest updatedAt in the whole family; chatting in a child moves the family up. */
  latestUpdatedAt: number;
  /** Number of conversations in the family, root included. */
  size: number;
};

export type SidebarFamilyRow<T extends SidebarConversation = SidebarConversation> = {
  item: T;
  depth: number;
  hasChildren: boolean;
  /** Set only on rows that have children and whose children are hidden. */
  collapsed: boolean;
  /** Set only on a root whose parent is not in the list. */
  parentMissing: boolean;
  /** On a folded row: every conversation hidden under it, for its running and waiting marks. */
  hiddenIds?: string[];
};

function newestFirst(a: SidebarConversation, b: SidebarConversation) {
  const delta = b.updatedAt - a.updatedAt;
  return delta !== 0 ? delta : a.id.localeCompare(b.id);
}

function parentOf(item: SidebarConversation): string | undefined {
  const parentId = item.parentId?.trim();
  return parentId && parentId !== item.id ? parentId : undefined;
}

/** Between families pins count on the root only, then the newest activity, then the root ID. */
function compareSidebarFamilies<T extends SidebarConversation>(
  a: SidebarFamily<T>,
  b: SidebarFamily<T>,
): number {
  return compareSidebarConversations(
    { ...a.root.item, updatedAt: a.latestUpdatedAt },
    { ...b.root.item, updatedAt: b.latestUpdatedAt },
  );
}

/**
 * Groups one list (one workspace group) into families, sorted with compareSidebarFamilies.
 * A conversation whose parent is not in the list becomes a root marked parentMissing; a
 * parent cycle (bad data) is broken the same way so every item appears exactly once.
 */
export function buildSidebarFamilies<T extends SidebarConversation>(
  items: readonly T[],
): SidebarFamily<T>[] {
  const byId = new Map<string, T>();
  for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item);
  const childrenOf = new Map<string, T[]>();
  for (const item of byId.values()) {
    const parentId = parentOf(item);
    if (!parentId || !byId.has(parentId)) continue;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(item);
    else childrenOf.set(parentId, [item]);
  }
  for (const siblings of childrenOf.values()) siblings.sort(newestFirst);

  const placed = new Set<string>();
  const families: SidebarFamily<T>[] = [];
  const grow = (item: T, depth: number, family: { latest: number; size: number }) => {
    placed.add(item.id);
    family.latest = Math.max(family.latest, item.updatedAt);
    family.size += 1;
    const node: SidebarFamilyNode<T> = { item, depth, children: [] };
    for (const child of childrenOf.get(item.id) ?? []) {
      if (placed.has(child.id)) continue;
      const childDepth = Math.min(depth + 1, SIDEBAR_FAMILY_MAX_LEVELS - 1);
      node.children.push(grow(child, childDepth, family));
    }
    return node;
  };
  const addFamily = (item: T, parentMissing: boolean) => {
    const family = { latest: item.updatedAt, size: 0 };
    const root = grow(item, 0, family);
    families.push({ root, parentMissing, latestUpdatedAt: family.latest, size: family.size });
  };
  for (const item of byId.values()) {
    const parentId = parentOf(item);
    if (!parentId) addFamily(item, false);
    else if (!byId.has(parentId)) addFamily(item, true);
  }
  // Whatever is left sits in a parent cycle: start a family at its newest member.
  for (const item of [...byId.values()].sort(newestFirst)) {
    if (!placed.has(item.id)) addFamily(item, true);
  }
  return families.sort(compareSidebarFamilies);
}

function descendantIds(node: SidebarFamilyNode): string[] {
  return node.children.flatMap((child) => [child.item.id, ...descendantIds(child)]);
}

/** Rows in display order; rows under a collapsed parent are left out. */
export function flattenSidebarFamilies<T extends SidebarConversation>(
  families: readonly SidebarFamily<T>[],
  collapsed: ReadonlySet<string> | readonly string[],
): SidebarFamilyRow<T>[] {
  const collapsedIds = collapsed instanceof Set ? collapsed : new Set(collapsed);
  const rows: SidebarFamilyRow<T>[] = [];
  const visit = (node: SidebarFamilyNode<T>, parentMissing: boolean) => {
    const hasChildren = node.children.length > 0;
    const isCollapsed = hasChildren && collapsedIds.has(node.item.id);
    rows.push({
      item: node.item,
      depth: node.depth,
      hasChildren,
      collapsed: isCollapsed,
      parentMissing,
      ...(isCollapsed ? { hiddenIds: descendantIds(node) } : {}),
    });
    if (isCollapsed) return;
    for (const child of node.children) visit(child, false);
  };
  for (const family of families) visit(family.root, family.parentMissing);
  return rows;
}

/** The first `limit` families; pages count families so a family is never split. */
export function sliceSidebarFamilies<T extends SidebarConversation>(
  families: readonly SidebarFamily<T>[],
  limit: number,
): SidebarFamily<T>[] {
  return families.slice(0, Math.max(0, Math.floor(limit)));
}

/** Every descendant of `id` in `items`, nearest generation first. */
export function descendantsOf<T extends SidebarConversation>(items: readonly T[], id: string): T[] {
  const childrenOf = new Map<string, T[]>();
  for (const item of items) {
    const parentId = parentOf(item);
    if (!parentId) continue;
    const siblings = childrenOf.get(parentId);
    if (siblings) siblings.push(item);
    else childrenOf.set(parentId, [item]);
  }
  const seen = new Set<string>([id]);
  const result: T[] = [];
  const queue = [id];
  for (let index = 0; index < queue.length; index += 1) {
    for (const child of childrenOf.get(queue[index]) ?? []) {
      if (seen.has(child.id)) continue;
      seen.add(child.id);
      result.push(child);
      queue.push(child.id);
    }
  }
  return result;
}

/**
 * IDs to delete for `ids` and all their descendants, children before parents and without
 * duplicates, so a failure part way never leaves a child whose parent is already gone.
 */
export function deleteOrder<T extends SidebarConversation>(
  items: readonly T[],
  ids: readonly string[],
): string[] {
  const byId = new Map(items.map((item) => [item.id, item] as const));
  const wanted: string[] = [];
  const seen = new Set<string>();
  for (const id of ids) {
    for (const candidate of [id, ...descendantsOf(items, id).map((item) => item.id)]) {
      if (seen.has(candidate)) continue;
      seen.add(candidate);
      wanted.push(candidate);
    }
  }
  const depthOf = (id: string) => {
    let depth = 0;
    const visited = new Set<string>([id]);
    let current = byId.get(id);
    let parentId = current ? parentOf(current) : undefined;
    while (parentId && !visited.has(parentId)) {
      current = byId.get(parentId);
      if (!current) break;
      visited.add(parentId);
      depth += 1;
      parentId = parentOf(current);
    }
    return depth;
  };
  const depths = new Map(wanted.map((id) => [id, depthOf(id)] as const));
  // Stable sort: deepest first, input order among equals.
  return wanted
    .map((id, index) => ({ id, index, depth: depths.get(id) ?? 0 }))
    .sort((a, b) => b.depth - a.depth || a.index - b.index)
    .map((entry) => entry.id);
}

/**
 * Whether the row's conversation is in `ids`, or, on a folded row, any conversation hidden
 * under it: a folded parent shows its children's running and waiting marks.
 */
export function familyHas(
  row: Pick<SidebarFamilyRow, "hiddenIds"> | undefined,
  id: string,
  ids: ReadonlySet<string>,
): boolean {
  return ids.has(id) || row?.hiddenIds?.some((hidden) => ids.has(hidden)) === true;
}
