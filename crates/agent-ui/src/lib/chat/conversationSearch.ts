import type { MentionComposerConversation } from "@liveagent/ui/components/chat/MentionComposerModel";
import {
  type ChatHistorySearchResponse,
  searchChatHistory,
} from "@liveagent/ui/lib/chat/historySearch";
import { scopeMentionConversations } from "@liveagent/ui/lib/chat/mentionConversationScope";

const HISTORY_SEARCH_FETCH_LIMIT = 80;
/** The largest page K-brain's history search accepts. */
const MENTION_SEARCH_FETCH_LIMIT = 200;
const HISTORY_SEARCH_RESULT_LIMIT = 30;

function normalizePreview(value: string) {
  return value.replace(/\s+/g, " ").trim();
}

export type PersistedConversationSearchResult = {
  id: string;
  title: string;
  cwd?: string;
  updatedAt?: number;
  searchPreview?: string;
  messageId?: string;
  messageIndex?: number;
};

function normalizeHistoryMatches(
  matches: ChatHistorySearchResponse["matches"],
  params: {
    currentWorkdir?: string;
    excludeConversationId?: string;
    limit?: number;
  },
): PersistedConversationSearchResult[] {
  const excludedId = params.excludeConversationId?.trim();
  const byConversation = new Map<string, PersistedConversationSearchResult & { score: number }>();
  for (const match of matches) {
    const id = match.conversationId.trim();
    const title = match.title.trim();
    if (!id || !title || id === excludedId) continue;
    const existing = byConversation.get(id);
    const score = Number.isFinite(match.score) ? match.score : 0;
    if (existing && existing.score >= score) continue;
    byConversation.set(id, {
      id,
      title,
      cwd: match.cwd?.trim() || undefined,
      updatedAt: match.updatedAt,
      searchPreview: normalizePreview(match.snippet),
      messageId: match.messageId?.trim() || undefined,
      messageIndex: typeof match.messageIndex === "number" ? match.messageIndex : undefined,
      score,
    });
  }

  const currentWorkdir = params.currentWorkdir?.trim();
  return [...byConversation.values()]
    .sort((a, b) => {
      const aSameWorkdir = Boolean(currentWorkdir && a.cwd === currentWorkdir);
      const bSameWorkdir = Boolean(currentWorkdir && b.cwd === currentWorkdir);
      if (aSameWorkdir !== bSameWorkdir) return aSameWorkdir ? -1 : 1;
      if (a.score !== b.score) return b.score - a.score;
      return (b.updatedAt ?? 0) - (a.updatedAt ?? 0);
    })
    .slice(0, Math.max(1, params.limit ?? HISTORY_SEARCH_RESULT_LIMIT))
    .map(({ score: _score, ...conversation }) => conversation);
}

export async function searchPersistedConversations(params: {
  query: string;
  currentWorkdir?: string;
  excludeConversationId?: string;
  limit?: number;
}): Promise<PersistedConversationSearchResult[]> {
  const query = params.query.trim();
  if (!query) return [];

  const response = await searchChatHistory({
    query,
    limit: HISTORY_SEARCH_FETCH_LIMIT,
  });
  return normalizeHistoryMatches(response.matches ?? [], params);
}

export async function searchMentionConversations(params: {
  query: string;
  currentConversationId: string;
  currentWorkdir?: string;
  limit?: number;
}): Promise<MentionComposerConversation[]> {
  const query = params.query.trim();
  if (!query) return [];

  // The history search is the one K-brain answers; memory_search with
  // includeHistory is refused there ("history_search_required"). It cannot
  // filter by workspace, so ask for the most it returns and filter here.
  const response = await searchChatHistory({
    query,
    limit: MENTION_SEARCH_FETCH_LIMIT,
  });
  // Deduplicate every fetched match first so the workspace filter runs before
  // the result limit, then keep the same scope and order as the "@" list.
  const matches = normalizeHistoryMatches(response.matches ?? [], {
    currentWorkdir: params.currentWorkdir,
    excludeConversationId: params.currentConversationId,
    limit: MENTION_SEARCH_FETCH_LIMIT,
  });
  return scopeMentionConversations(matches, {
    currentConversationId: params.currentConversationId,
    currentWorkdir: params.currentWorkdir,
  }).slice(0, Math.max(1, params.limit ?? HISTORY_SEARCH_RESULT_LIMIT));
}
