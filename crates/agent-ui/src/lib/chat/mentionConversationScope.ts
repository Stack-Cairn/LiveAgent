import { workspaceProjectPathKey } from "@liveagent/ui/lib/settings/workspaceProjects";
import type { SidebarConversation } from "@liveagent/ui/lib/sidebar/types";

type ScopedConversation = {
  id: string;
  title?: string | null;
  cwd?: string | null;
  updatedAt?: number;
  searchPreview?: string | null;
};

/**
 * Orders "@" conversation candidates newest first. Shared by the candidate
 * list and the keyword search so both hosts show the same order.
 */
export function compareMentionConversationRecency(
  a: ScopedConversation,
  b: ScopedConversation,
): number {
  // A missing timestamp counts as oldest; equal timestamps fall back to the id
  // so the order does not depend on the order each host supplies.
  const aTime = Number.isFinite(a.updatedAt) ? (a.updatedAt as number) : Number.NEGATIVE_INFINITY;
  const bTime = Number.isFinite(b.updatedAt) ? (b.updatedAt as number) : Number.NEGATIVE_INFINITY;
  if (aTime !== bTime) return aTime > bTime ? -1 : 1;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

/** The sidebar rows "@" may offer: persisted rows only, with the fields the composer reads. */
export function mentionableSidebarConversations(rows: Iterable<SidebarConversation>) {
  return Array.from(rows)
    .filter((row) => !row.isPending)
    .map(({ id, title, cwd, updatedAt, messageCount }) => ({
      id,
      title,
      cwd,
      updatedAt,
      messageCount,
    }));
}

/**
 * Whether a local "@" candidate matches the typed keyword (case-insensitive).
 * Only the title and the search preview count: every candidate shares the
 * current workspace, so `cwd` would match a path fragment for all of them, and
 * a raw id fragment is noise. An empty query matches everything.
 */
export function mentionConversationMatchesQuery(
  conversation: { title?: string | null; searchPreview?: string | null },
  query: string,
): boolean {
  const needle = query.trim().toLowerCase();
  if (!needle) return true;
  return (
    (conversation.title ?? "").toLowerCase().includes(needle) ||
    (conversation.searchPreview ?? "").toLowerCase().includes(needle)
  );
}

/**
 * Keyword candidates: the server's matches plus the local conversations that
 * match `query` (see mentionConversationMatchesQuery), newest first. A server
 * match is kept even when its title lacks the keyword (the hit may be in the
 * messages), and a conversation in both keeps the server entry, which carries
 * the match preview. Without a query the whole local list is merged.
 */
export function mergeConversationSearch<T extends ScopedConversation>(
  serverMatches: readonly T[],
  conversations: readonly T[],
  query = "",
): T[] {
  const serverIds = new Set(serverMatches.map((match) => match.id));
  return [
    ...serverMatches,
    ...conversations.filter(
      (conversation) =>
        !serverIds.has(conversation.id) && mentionConversationMatchesQuery(conversation, query),
    ),
  ].sort(compareMentionConversationRecency);
}

/**
 * The conversations an "@" mention may offer: those in the same workspace as
 * the current conversation, without the current conversation itself, newest
 * first. A conversation with no workspace offers nothing.
 */
export function scopeMentionConversations<T extends ScopedConversation>(
  conversations: readonly T[],
  params: { currentConversationId?: string; currentWorkdir?: string },
): T[] {
  const workdirKey = workspaceProjectPathKey(params.currentWorkdir);
  if (!workdirKey) return [];
  const currentId = params.currentConversationId?.trim();
  return conversations
    .filter(
      (conversation) =>
        conversation.id !== currentId && workspaceProjectPathKey(conversation.cwd) === workdirKey,
    )
    .sort(compareMentionConversationRecency);
}
