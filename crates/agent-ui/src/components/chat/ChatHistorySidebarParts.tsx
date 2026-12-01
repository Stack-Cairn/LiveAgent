// ChatHistorySidebar 的独立小件：分支来源查找、稳定事件、历史加载骨架、工作区运行点，
// 以及子会话家族的展开行。从 ChatHistorySidebar.tsx 原样挪出，行为不变。
import { workspaceProjectPathKey } from "@liveagent/app/lib/settings";
import { Skeleton } from "@liveagent/ui/components/ui/skeleton";
import { useLocale } from "@liveagent/ui/i18n/index";
import { cn } from "@liveagent/ui/lib/shared/utils";
import { useCallback, useMemo, useRef } from "react";
import {
  buildSidebarFamilies,
  flattenSidebarFamilies,
  type SidebarFamilyRow,
  sliceSidebarFamilies,
} from "../../lib/sidebar/families";
import type { SidebarConversation } from "../../lib/sidebar/types";

const HISTORY_LOADING_SKELETON_ROWS = [
  { title: "w-36", meta: "w-20" },
  { title: "w-44", meta: "w-24" },
  { title: "w-32", meta: "w-16" },
  { title: "w-40", meta: "w-28" },
  { title: "w-28", meta: "w-20" },
] as const;

export function forkSourceFor(
  bySessionId: ReadonlyMap<string, SidebarConversation>,
  item: SidebarConversation,
) {
  const source = item.forkedFromSessionId ? bySessionId.get(item.forkedFromSessionId) : undefined;
  return source && source.id !== item.id ? { id: source.id, title: source.title } : null;
}

export function useStableEvent<Args extends unknown[], Return>(
  handler: (...args: Args) => Return,
): (...args: Args) => Return {
  const handlerRef = useRef(handler);
  handlerRef.current = handler;

  return useCallback((...args: Args) => handlerRef.current(...args), []);
}

export function HistoryListLoadingSkeleton() {
  const { t } = useLocale();

  return (
    <div
      className="space-y-1.5 pt-1"
      role="status"
      aria-live="polite"
      aria-label={t("sidebar.readingHistory")}
    >
      <div className="flex items-center gap-2 px-2 pb-1 text-xs font-medium text-muted-foreground/75">
        <span className="relative flex size-2 shrink-0" aria-hidden="true">
          <span className="absolute inline-flex size-full animate-ping rounded-full bg-primary/35 opacity-75" />
          <span className="relative inline-flex size-2 rounded-full bg-primary/70" />
        </span>
        <span>{t("sidebar.readingHistory")}</span>
      </div>
      {HISTORY_LOADING_SKELETON_ROWS.map((row) => (
        <div key={`${row.title}-${row.meta}`} className="rounded-lg px-2 py-2.5">
          <div className="flex items-start gap-2">
            <Skeleton className="mt-1 size-3.5 shrink-0 rounded-md" />
            <div className="min-w-0 flex-1 space-y-2">
              <Skeleton className={cn("h-3.5 rounded", row.title)} />
              <Skeleton className={cn("h-2.5 rounded", row.meta)} />
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

export function useVisibleRunningProjectPathKeys(
  items: readonly SidebarConversation[],
  runningConversationIds: ReadonlySet<string>,
  runningProjectPathKeys: ReadonlySet<string>,
  approvalConversationIds: ReadonlySet<string>,
  questionConversationIds: ReadonlySet<string>,
) {
  return useMemo(() => {
    // A conversation waiting on the user — for a tool approval or for an
    // AskUserQuestion answer — is suspended, not working. Both must drop out of
    // the workspace's "running" dot the same way, or the two blocked states
    // would disagree at the project-row level.
    if (approvalConversationIds.size === 0 && questionConversationIds.size === 0) {
      return runningProjectPathKeys;
    }

    const blockedOnlyCandidates = new Set<string>();
    const activelyRunningPathKeys = new Set<string>();
    for (const item of items) {
      if (!runningConversationIds.has(item.id)) continue;
      const pathKey = workspaceProjectPathKey(item.cwd ?? "");
      if (!pathKey) continue;
      if (approvalConversationIds.has(item.id) || questionConversationIds.has(item.id)) {
        blockedOnlyCandidates.add(pathKey);
      } else {
        activelyRunningPathKeys.add(pathKey);
      }
    }

    let next: Set<string> | null = null;
    for (const pathKey of blockedOnlyCandidates) {
      if (activelyRunningPathKeys.has(pathKey) || !runningProjectPathKeys.has(pathKey)) continue;
      next ??= new Set(runningProjectPathKeys);
      next.delete(pathKey);
    }
    return next ?? runningProjectPathKeys;
  }, [
    approvalConversationIds,
    questionConversationIds,
    items,
    runningConversationIds,
    runningProjectPathKeys,
  ]);
}

export type SidebarHistoryRow = SidebarFamilyRow<SidebarConversation>;

export const NO_COLLAPSED_FAMILIES: readonly string[] = [];

export const flatHistoryRow = (item: SidebarConversation): SidebarHistoryRow => ({
  item,
  depth: 0,
  hasChildren: false,
  collapsed: false,
  parentMissing: false,
});

/**
 * Rows of one list (one workspace group, or the whole recent list). Without child sessions the
 * list keeps its own order and `limit` counts conversations, exactly as before; with them the
 * list is grouped into families and `limit` counts families, so a family is never split.
 * `hidden` is how many conversations or families the limit left out. `listedElsewhere` holds
 * conversations shown in another section (a pinned parent): their children are not marked as
 * having a missing parent.
 */
export function sidebarHistoryRows(
  items: readonly SidebarConversation[],
  collapsedFamilies: readonly string[],
  limit = Number.POSITIVE_INFINITY,
  listedElsewhere?: ReadonlyMap<string, SidebarConversation>,
): { rows: SidebarHistoryRow[]; hidden: number } {
  if (!items.some((item) => item.parentId?.trim())) {
    const visible = items.slice(0, limit);
    return { rows: visible.map(flatHistoryRow), hidden: items.length - visible.length };
  }
  const families = buildSidebarFamilies(items);
  const shown = Number.isFinite(limit) ? sliceSidebarFamilies(families, limit) : families;
  const rows = flattenSidebarFamilies(shown, collapsedFamilies).map((row) =>
    row.parentMissing && listedElsewhere?.has(row.item.parentId?.trim() ?? "")
      ? { ...row, parentMissing: false }
      : row,
  );
  return { rows, hidden: families.length - shown.length };
}

/** Next folded set after toggling one parent. */
export function toggleCollapsedFamily(collapsed: readonly string[], parentId: string): string[] {
  return collapsed.includes(parentId)
    ? collapsed.filter((id) => id !== parentId)
    : [...collapsed, parentId];
}
