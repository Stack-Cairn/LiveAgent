// K-brain's role table (capability session_roles): GET and PUT /v1/roles. Every answer is the
// whole table with its revision; a PUT names the revision the edit was made on and K-brain
// answers 409 when the table changed since. The wire shape is converted in
// @liveagent/ui/lib/settings/roles, shared with the Gateway settings sync.

import { rolesFromWire, rolesToWire } from "@liveagent/ui/lib/settings/roles";
import type { Role } from "@liveagent/ui/lib/settings/types";
import { fetchKBrain } from "./transport";

type KBrainRoleTable = { revision: number; roles: Role[] };

async function requestRoles(path: string, init: RequestInit = {}): Promise<KBrainRoleTable> {
  const response = await fetchKBrain(path, init);
  const body = await response.text();
  if (!response.ok) {
    let message = body;
    try {
      const parsed = JSON.parse(body) as { error?: string; message?: string };
      message = parsed.error ?? parsed.message ?? body;
    } catch {
      // Keep a non-JSON error body as is.
    }
    throw Object.assign(new Error(message || `K-brain role request failed (${response.status})`), {
      status: response.status,
    });
  }
  const parsed = JSON.parse(body) as { revision?: unknown; roles?: unknown };
  const revision = typeof parsed.revision === "number" ? parsed.revision : Number.NaN;
  if (!Number.isSafeInteger(revision) || revision < 0 || !Array.isArray(parsed.roles)) {
    throw new Error("K-brain returned an invalid role table");
  }
  return { revision, roles: rolesFromWire(parsed.roles) };
}

export function getKBrainRoles(): Promise<KBrainRoleTable> {
  return requestRoles("/v1/roles");
}

/**
 * Replaces the table; rejects with status 409 when it changed since `baseRevision`.
 * `avatarIcons`: the backend stores avatar icons (role_avatar_icons); otherwise none is sent.
 */
export function replaceKBrainRoles(
  roles: readonly Role[],
  baseRevision: number | undefined,
  options: { avatarIcons?: boolean } = {},
): Promise<KBrainRoleTable> {
  return requestRoles("/v1/roles", {
    method: "PUT",
    body: JSON.stringify({
      roles: rolesToWire(roles, options),
      ...(baseRevision === undefined ? {} : { baseRevision }),
    }),
  });
}
