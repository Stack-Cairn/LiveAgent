/** Navigation visibility only; these switches never disable the underlying resources. */
export const SIDEBAR_SHORTCUTS = [
  { id: "roles", labelKey: "settings.navRoles" },
  { id: "skills", labelKey: "settings.navSkills" },
  { id: "mcp", labelKey: "settings.navMcp" },
  { id: "cron", labelKey: "settings.navCron" },
  { id: "planning", labelKey: "settings.navPlanning" },
  { id: "image-studio", labelKey: "settings.navImageStudio" },
  { id: "memory", labelKey: "settings.navMemory" },
] as const;

export type SidebarShortcutId = (typeof SIDEBAR_SHORTCUTS)[number]["id"];
export type SidebarShortcuts = Record<SidebarShortcutId, boolean>;

export function normalizeSidebarShortcuts(input: unknown): SidebarShortcuts {
  const value = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    roles: value.roles !== false,
    skills: value.skills !== false,
    mcp: value.mcp !== false,
    cron: value.cron !== false,
    planning: value.planning !== false,
    "image-studio": value["image-studio"] !== false,
    memory: value.memory !== false,
  };
}

let lastVisible: { stored: unknown; supported: boolean; value: SidebarShortcuts } | null = null;

/**
 * The hubs the sidebar, the command palette and the back / forward history may open: the user's
 * switches, with roles only while the backend has roles. The settings carry the role table's
 * revision exactly then (the desktop reads K-brain's session_roles; the WebUI gets it with the
 * settings snapshot), so every host decides the same way.
 */
export function visibleSidebarShortcuts(
  settings: { customSettings: { sidebarShortcuts?: unknown }; rolesRevision?: number } | undefined,
): SidebarShortcuts {
  const stored = settings?.customSettings.sidebarShortcuts;
  const supported = settings?.rolesRevision !== undefined;
  // The same answer for the same input, so the memoized sidebar is not re-rendered by it.
  if (lastVisible && lastVisible.stored === stored && lastVisible.supported === supported) {
    return lastVisible.value;
  }
  const shortcuts = normalizeSidebarShortcuts(stored);
  const value = { ...shortcuts, roles: shortcuts.roles && supported };
  lastVisible = { stored, supported, value };
  return value;
}
