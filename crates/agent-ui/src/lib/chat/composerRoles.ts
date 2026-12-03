// What the composer's role picker needs: the host's role table, whether the backend has roles
// (K-brain session_roles), which conversations can still take one, and the role picked in a
// new conversation before its first message ("pending"); also whether @ can name roles. Each
// host publishes its part here; every pane's composer reads it for its own conversation.
// The pending choice lives in memory
// only: the first message carries it into the create request, and after that the session
// summary's own role is what the composer shows.

import { useSyncExternalStore } from "react";
import type { Role } from "../settings/types";

type ComposerRolesHost = {
  /** The connected backend has roles; read from the settings (rolesRevision). */
  supported: boolean;
  roles: readonly Role[];
  /** Whether the conversation has no backend session yet, so its role can still be chosen. */
  canChoose: (conversationId: string) => boolean;
  /** The backend opens child sessions with a role (agent_roles), so @ can name roles. */
  mentionable?: boolean;
};

const NO_HOST: ComposerRolesHost = { supported: false, roles: [], canChoose: () => false };

let host = NO_HOST;
let pending: ReadonlyMap<string, string> = new Map();
const listeners = new Set<() => void>();

function notify() {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishComposerRoles(next: ComposerRolesHost): void {
  if (
    host.supported === next.supported &&
    host.roles === next.roles &&
    host.canChoose === next.canChoose &&
    host.mentionable === next.mentionable
  ) {
    return;
  }
  host = next;
  notify();
}

/** The published host state, outside React (send checks). */
export function peekComposerRoles(): ComposerRolesHost {
  return host;
}

export function useComposerRoles(): ComposerRolesHost {
  return useSyncExternalStore(
    subscribe,
    () => host,
    () => host,
  );
}

/** The role picked for a conversation that has no session yet. */
export function pendingRoleId(conversationId: string): string | undefined {
  return pending.get(conversationId.trim());
}

/** Picks (or with null, drops) the role a new conversation is created with. */
export function setPendingRole(conversationId: string, roleId: string | null): void {
  const id = conversationId.trim();
  if (!id || (roleId ?? undefined) === pending.get(id)) return;
  const next = new Map(pending);
  if (roleId) next.set(id, roleId);
  else next.delete(id);
  pending = next;
  notify();
}

/** A draft got its real ID: its pending role follows it. */
export function movePendingRole(fromConversationId: string, toConversationId: string): void {
  const roleId = pendingRoleId(fromConversationId);
  if (!roleId) return;
  setPendingRole(fromConversationId, null);
  setPendingRole(toConversationId, roleId);
}

export function usePendingRoleId(conversationId: string): string | undefined {
  return useSyncExternalStore(
    subscribe,
    () => pending.get(conversationId.trim()),
    () => pending.get(conversationId.trim()),
  );
}
