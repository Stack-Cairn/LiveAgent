// Sidebar 家族的展开行与折叠切换。折叠集合由调用方保存
// （customSettings.chatSidebar.collapsedFamilies），这里只算行和下一份集合。

import { useCallback, useMemo } from "react";
import {
  buildSidebarFamilies,
  flattenSidebarFamilies,
  type SidebarFamily,
  type SidebarFamilyRow,
  sliceSidebarFamilies,
} from "./families";
import type { SidebarConversation } from "./types";

export type SidebarFamiliesState<T extends SidebarConversation = SidebarConversation> = {
  /** Families after the limit, in display order. */
  families: SidebarFamily<T>[];
  /** Expanded rows of those families; children of collapsed parents are left out. */
  rows: SidebarFamilyRow<T>[];
  /** Families left out by the limit. */
  hiddenFamilyCount: number;
  toggleCollapsed: (parentId: string) => void;
};

export function useSidebarFamilies<T extends SidebarConversation>(
  items: readonly T[],
  collapsedFamilies: readonly string[],
  onCollapsedFamiliesChange: (next: string[]) => void,
  options?: { limit?: number },
): SidebarFamiliesState<T> {
  const limit = options?.limit;
  const allFamilies = useMemo(() => buildSidebarFamilies(items), [items]);
  const families = useMemo(
    () => (limit === undefined ? allFamilies : sliceSidebarFamilies(allFamilies, limit)),
    [allFamilies, limit],
  );
  const rows = useMemo(
    () => flattenSidebarFamilies(families, collapsedFamilies),
    [families, collapsedFamilies],
  );
  const toggleCollapsed = useCallback(
    (parentId: string) => {
      const next = collapsedFamilies.includes(parentId)
        ? collapsedFamilies.filter((id) => id !== parentId)
        : [...collapsedFamilies, parentId];
      onCollapsedFamiliesChange(next);
    },
    [collapsedFamilies, onCollapsedFamiliesChange],
  );
  return {
    families,
    rows,
    hiddenFamilyCount: allFamilies.length - families.length,
    toggleCollapsed,
  };
}
