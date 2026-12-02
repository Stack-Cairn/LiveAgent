// The roles each user message sent from this window named (its run's referenced_roles), by
// message ID. K-brain's history does not return them, and the transcript is rebuilt from it
// after every turn, so the record is put back on the read messages here. It lives in memory:
// after a restart a message has no record and its role tokens read as text.

import {
  getUserMessageNamedRoleIds,
  setUserMessageNamedRoleIds,
} from "@liveagent/ui/lib/chat/uploadedFiles";

const LIMIT = 500;
const records = new Map<string, string[]>();

export function rememberNamedRoles(messageId: string, roleIds: readonly string[]) {
  records.delete(messageId);
  if (roleIds.length === 0) return;
  records.set(messageId, [...roleIds]);
  if (records.size > LIMIT) records.delete(records.keys().next().value as string);
}

/** A user message read from K-brain, with the roles it named when this window recorded them. */
export function withNamedRoles<T extends object>(message: T, messageId: string | undefined): T {
  const ids = messageId ? records.get(messageId) : undefined;
  if (!ids || getUserMessageNamedRoleIds(message as Record<string, unknown>).length > 0) {
    return message;
  }
  const next = { ...message };
  setUserMessageNamedRoleIds(next, ids);
  return next;
}
