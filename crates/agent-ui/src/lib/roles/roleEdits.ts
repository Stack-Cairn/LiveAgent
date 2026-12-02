// Edits of the role table, shared by the settings' roles section and the roles page so both make
// the same change through updateRoles. Each takes the latest settings (the host's setSettings
// updater), so quick edits in a row compose instead of overwriting each other; the host's save
// path writes them to K-brain one at a time.

import { forgetRoleWireOriginals, ROLE_LIMITS, updateRoles } from "../settings/roles";
import type { AppSettings, Role } from "../settings/types";
import { createUuid } from "../shared/id";

type RoleFields = Omit<Role, "id" | "enabled">;

/** A new role (enabled, fresh ID) or the edited fields of an existing one (ID and switch kept). */
export function saveRoleEdit(
  prev: AppSettings,
  target: { id: string } | "new",
  fields: RoleFields,
): AppSettings {
  if (target === "new") {
    return updateRoles(prev, [
      ...prev.roles,
      { id: `role-${createUuid()}`, enabled: true, ...fields },
    ]);
  }
  return updateRoles(
    prev,
    prev.roles.map((role) =>
      role.id === target.id ? { id: role.id, enabled: role.enabled, ...fields } : role,
    ),
  );
}

export function removeRoleEdit(prev: AppSettings, id: string): AppSettings {
  forgetRoleWireOriginals([id]);
  return updateRoles(
    prev,
    prev.roles.filter((role) => role.id !== id),
  );
}

/** Sets the switch to a value (not a toggle), so a repeated click does not undo itself. */
export function setRoleEnabledEdit(prev: AppSettings, id: string, enabled: boolean): AppSettings {
  if (!prev.roles.some((role) => role.id === id && role.enabled !== enabled)) return prev;
  return updateRoles(
    prev,
    prev.roles.map((role) => (role.id === id ? { ...role, enabled } : role)),
  );
}

type PresetRolesEdit =
  | { kind: "added"; settings: AppSettings; ids: string[] }
  | { kind: "none" }
  | { kind: "overLimit"; count: number };

/**
 * Appends the presets whose IDs the table does not have yet, enabled. All of them go into one
 * save of the whole table, so K-brain takes all or none: a refusal (an ID taken by an entry this
 * version does not show, the role limit) leaves the table as it was.
 */
export function addPresetRolesEdit(prev: AppSettings, presets: readonly Role[]): PresetRolesEdit {
  const taken = new Set(prev.roles.map((role) => role.id));
  const missing = presets.filter((role) => !taken.has(role.id));
  if (missing.length === 0) return { kind: "none" };
  if (prev.roles.length + missing.length > ROLE_LIMITS.roles) {
    return { kind: "overLimit", count: missing.length };
  }
  forgetRoleWireOriginals(missing.map((role) => role.id));
  return {
    kind: "added",
    settings: updateRoles(prev, [
      ...prev.roles,
      ...missing.map((role) => ({ ...role, enabled: true })),
    ]),
    ids: missing.map((role) => role.id),
  };
}
