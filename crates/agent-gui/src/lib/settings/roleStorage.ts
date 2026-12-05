// Session roles in the settings (K-brain session_roles). The table lives in K-brain only: it is
// read when the settings load and written back, whole, against a base revision. Role writes run
// one at a time. Each writer (this window, or one WebUI tab) remembers the revisions its own
// writes produced, so an edit made before its previous write returned is written against that
// write's result instead of being refused as stale. A write that is still refused (another
// window, WebUI tab or app changed the table) reads the table again and reports the conflict,
// so no edit silently overwrites another.

import { KBRAIN_AGENT_ROLES_CAPABILITY } from "@liveagent/ui/lib/chat/mentionReferences";
import { hasFrozenCapability } from "@liveagent/ui/lib/kbrain/health";
import { forgetRoleWireOriginals } from "@liveagent/ui/lib/settings/roles";
import { createKBrainClient } from "../kbrain/client";
import { getKBrainRoles, replaceKBrainRoles } from "../kbrain/roles";
import { subscribeKBrainRuntimeConnection } from "../kbrain/runtimeConnection";
import {
  KBRAIN_ROLE_AVATAR_ICONS_CAPABILITY,
  KBRAIN_SESSION_ROLES_CAPABILITY,
} from "../kbrain/types";
import type { AppSettings } from "./index";

type RoleSettings = Pick<
  AppSettings,
  "roles" | "rolesRevision" | "roleDispatch" | "roleAvatarIcons"
>;

/** The writer of edits made in this window. */
const LOCAL_WRITER = "local";
const MAX_WRITES_PER_WRITER = 32;

/** writer → (base revision → revision its write produced). */
const ownWrites = new Map<string, Map<number, number>>();
let writeQueue: Promise<unknown> = Promise.resolve();
let watchingConnection = false;
let lastLoadFailed = false;

function watchConnection() {
  if (watchingConnection) return;
  watchingConnection = true;
  // Another K-brain has its own revisions and its own roles.
  subscribeKBrainRuntimeConnection(() => {
    ownWrites.clear();
    forgetRoleWireOriginals();
  });
}

/** The revision `writer`'s own writes advanced `base` to. */
function ownRevision(writer: string | null, base: number): number {
  const chain = writer === null ? undefined : ownWrites.get(writer);
  let revision = base;
  for (let step = 0; chain?.has(revision) && step < MAX_WRITES_PER_WRITER; step += 1) {
    revision = chain.get(revision) ?? revision;
  }
  return revision;
}

function recordOwnWrite(writer: string | null, base: number | undefined, revision: number) {
  if (writer === null || base === undefined) return;
  const chain = ownWrites.get(writer) ?? new Map<number, number>();
  chain.set(base, revision);
  while (chain.size > MAX_WRITES_PER_WRITER) chain.delete(chain.keys().next().value as number);
  ownWrites.set(writer, chain);
}

/**
 * The role table, or no roles (and no revision) when the backend lacks the capability,
 * whether @ can name roles (agent_roles) and whether avatars may carry an icon
 * (role_avatar_icons). Both flags are always set, so a load replaces a stored value.
 */
export async function loadKBrainRoleSettings(): Promise<RoleSettings> {
  watchConnection();
  try {
    const health = await createKBrainClient().getHealth();
    lastLoadFailed = false;
    if (!hasFrozenCapability(health, KBRAIN_SESSION_ROLES_CAPABILITY)) {
      return { roles: [], roleDispatch: false, roleAvatarIcons: false };
    }
    const table = await getKBrainRoles();
    return {
      roles: table.roles,
      rolesRevision: table.revision,
      roleDispatch: hasFrozenCapability(health, KBRAIN_AGENT_ROLES_CAPABILITY),
      roleAvatarIcons: hasFrozenCapability(health, KBRAIN_ROLE_AVATAR_ICONS_CAPABILITY),
    };
  } catch (error) {
    // Roles stay hidden until a retry succeeds; the rest of the settings still load.
    lastLoadFailed = true;
    console.warn("Failed to load K-brain roles", error);
    return { roles: [], roleDispatch: false, roleAvatarIcons: false };
  }
}

/** Reads the roles again when the last read failed; undefined when there is nothing to retry. */
export async function retryKBrainRoleSettings(): Promise<RoleSettings | undefined> {
  if (!lastLoadFailed) return undefined;
  const loaded = await loadKBrainRoleSettings();
  return lastLoadFailed ? undefined : loaded;
}

export function rolesChanged(prev: AppSettings, next: AppSettings): boolean {
  return (
    next.rolesRevision !== undefined && JSON.stringify(prev.roles) !== JSON.stringify(next.roles)
  );
}

async function writeRoles(
  next: AppSettings,
  writer: string | null,
): Promise<RoleSettings & { conflict?: true; error?: unknown }> {
  const base =
    next.rolesRevision === undefined ? undefined : ownRevision(writer, next.rolesRevision);
  try {
    // The flag the settings loaded with the table: a backend without it refuses an icon.
    const table = await replaceKBrainRoles(next.roles, base, {
      avatarIcons: next.roleAvatarIcons === true,
    });
    recordOwnWrite(writer, base, table.revision);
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

/**
 * Writes `next.roles` against `next.rolesRevision` (the revision the edit was made on), moved
 * past the writer's own earlier writes. `writer` is this window by default, a WebUI tab's ID for
 * its synced edits, or null for an edit whose writer is unknown (no revision is moved). On any
 * failure the table is read again, so the settings drop the unsaved edit; `conflict` is set when
 * the table had changed elsewhere.
 */
export function saveKBrainRoleSettings(
  next: AppSettings,
  writer: string | null = LOCAL_WRITER,
): Promise<RoleSettings & { conflict?: true; error?: unknown }> {
  watchConnection();
  const run = writeQueue.catch(() => undefined).then(() => writeRoles(next, writer));
  writeQueue = run;
  return run;
}
