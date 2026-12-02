// Session roles in the settings (K-brain session_roles). The table lives in K-brain only: it is
// read when the settings load and written back, whole, with the revision it was read at. A
// write against a stale revision (another window, the WebUI or another app changed the table)
// is refused by K-brain; the table is then read again and the save reports the conflict, so no
// edit silently overwrites another.

import { hasFrozenCapability } from "@liveagent/ui/lib/kbrain/health";
import { createKBrainClient } from "../kbrain/client";
import { getKBrainRoles, replaceKBrainRoles } from "../kbrain/roles";
import { KBRAIN_SESSION_ROLES_CAPABILITY } from "../kbrain/types";
import type { AppSettings } from "./index";

type RoleSettings = Pick<AppSettings, "roles" | "rolesRevision">;

/** The role table, or no roles (and no revision) when the backend lacks the capability. */
export async function loadKBrainRoleSettings(): Promise<RoleSettings> {
  try {
    const health = await createKBrainClient().getHealth();
    if (!hasFrozenCapability(health, KBRAIN_SESSION_ROLES_CAPABILITY)) return { roles: [] };
    const table = await getKBrainRoles();
    return { roles: table.roles, rolesRevision: table.revision };
  } catch (error) {
    // Roles stay hidden until the settings load again; the rest of the settings still load.
    console.warn("Failed to load K-brain roles", error);
    return { roles: [] };
  }
}

export function rolesChanged(prev: AppSettings, next: AppSettings): boolean {
  return (
    next.rolesRevision !== undefined && JSON.stringify(prev.roles) !== JSON.stringify(next.roles)
  );
}

/**
 * Writes `next.roles` against `next.rolesRevision` (the revision the edit was made on: this
 * window's, or the WebUI's for an edit it synced here). On any failure the table is read again,
 * so the settings drop the unsaved edit; `conflict` is set when the table had changed.
 */
export async function saveKBrainRoleSettings(
  next: AppSettings,
): Promise<RoleSettings & { conflict?: true; error?: unknown }> {
  try {
    const table = await replaceKBrainRoles(next.roles, next.rolesRevision);
    return { roles: table.roles, rolesRevision: table.revision };
  } catch (error) {
    const conflict = (error as { status?: number }).status === 409;
    const table = await getKBrainRoles().catch(() => undefined);
    if (!table) throw error;
    return {
      roles: table.roles,
      rolesRevision: table.revision,
      ...(conflict ? { conflict: true as const } : { error }),
    };
  }
}
