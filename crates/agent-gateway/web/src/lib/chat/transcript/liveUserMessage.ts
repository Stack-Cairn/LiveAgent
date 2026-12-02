// What a live user_message event carries besides its text: the conversations it references and
// the roles it named. The desktop sends the roles its run names (named_role_ids, the run's
// referenced_roles) and the requested roles its own table refused (dropped_roles); only the
// named roles' tokens show as role chips.

import {
  type ConversationMentionReference,
  normalizeConversationMentionReferences,
} from "@liveagent/ui/lib/chat/mentionReferences";

type DroppedRole = { id: string; name: string };

type UserMessageRoles = { namedRoleIds?: string[]; droppedRoles?: DroppedRole[] };

export function normalizeLiveConversationReferences(
  raw: unknown,
  currentConversationId: string,
): ConversationMentionReference[] {
  if (!Array.isArray(raw)) return [];
  const references: ConversationMentionReference[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const record = item as Record<string, unknown>;
    const reference: ConversationMentionReference = {
      id: typeof record.id === "string" ? record.id : "",
      title: typeof record.title === "string" ? record.title : "",
      ...(typeof record.cwd === "string" ? { cwd: record.cwd } : {}),
    };
    const updatedAt = record.updated_at ?? record.updatedAt;
    if (typeof updatedAt === "number") reference.updatedAt = updatedAt;
    references.push(reference);
  }
  return normalizeConversationMentionReferences(references, currentConversationId);
}

/** An entry's named-role field: nothing when the message has no record. */
export function namedRolesField(ids: readonly string[] | undefined): UserMessageRoles {
  return ids && ids.length > 0 ? { namedRoleIds: [...ids] } : {};
}

/** The role record of a user_message event; a field is absent when the event does not say. */
export function readUserMessageRoles(event: object): UserMessageRoles {
  const payload = event as { named_role_ids?: unknown; dropped_roles?: unknown };
  const roles: UserMessageRoles = {};
  if (Array.isArray(payload.named_role_ids)) {
    roles.namedRoleIds = payload.named_role_ids.filter(
      (id): id is string => typeof id === "string" && id.trim() !== "",
    );
  }
  if (Array.isArray(payload.dropped_roles)) {
    roles.droppedRoles = payload.dropped_roles.flatMap((item) => {
      const record = (item ?? {}) as Record<string, unknown>;
      const id = typeof record.id === "string" ? record.id.trim() : "";
      const name = typeof record.name === "string" ? record.name.trim() : "";
      return id ? [{ id, name: name || id }] : [];
    });
  }
  return roles;
}

/**
 * A user entry with the event's role record. The desktop's list replaces the one this tab
 * requested (its own table may have refused some); an event without a list keeps the entry's.
 */
export function withUserMessageRoles<T extends UserMessageRoles>(
  user: T,
  roles: UserMessageRoles,
): T {
  let next = user;
  if (
    roles.namedRoleIds &&
    roles.namedRoleIds.join("\n") !== (user.namedRoleIds ?? []).join("\n")
  ) {
    const { namedRoleIds: _previous, ...rest } = next;
    next = { ...rest, ...namedRolesField(roles.namedRoleIds) } as T;
  }
  if (roles.droppedRoles?.length) next = { ...next, droppedRoles: roles.droppedRoles };
  return next;
}
