// Opening a hub page from outside the workbench, such as the roles page from the roles section of
// the settings overlay. The sidebar, which every host mounts with its own hub handler, listens.
import { useEffect, useRef } from "react";
import type { SidebarShortcutId } from "../settings/sidebarShortcuts";

const listeners = new Set<(id: SidebarShortcutId) => void>();

/** Whether a mounted workbench can open a hub now; a link to one is shown only then. */
export function canRequestResourceHub(): boolean {
  return listeners.size > 0;
}

export function requestResourceHub(id: SidebarShortcutId): void {
  for (const listener of [...listeners]) listener(id);
}

export function useResourceHubRequests(open: (id: SidebarShortcutId) => void): void {
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    const listener = (id: SidebarShortcutId) => openRef.current(id);
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }, []);
}
