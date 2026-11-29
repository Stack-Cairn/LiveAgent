import { scopeMentionConversations } from "@liveagent/ui/lib/chat/mentionConversationScope";
import { useMemo } from "react";

type MentionableConversation = {
  id: string;
  cwd?: string | null;
  updatedAt?: number;
};

type ConversationMentionsProps<T extends MentionableConversation> = {
  conversationId?: string;
  workdir?: string;
  mentionableConversations?: T[];
  searchMentionableConversations?: (query: string) => Promise<T[]>;
  /** Backend capability conversation_references; without it no conversation can be referenced. */
  conversationReferencesSupported?: boolean;
};

const NO_CONVERSATIONS: never[] = [];

/**
 * What the composer's "@ → 会话" category offers: enabled only in agent mode on a backend
 * that reads referenced conversations; candidates are the other conversations of the same
 * workspace, newest first. Shared by both hosts through ChatComposerBar.
 */
export function useConversationMentions<T extends MentionableConversation>(
  props: ConversationMentionsProps<T>,
  isAgentMode: boolean,
) {
  const {
    conversationId,
    workdir,
    mentionableConversations = NO_CONVERSATIONS,
    searchMentionableConversations,
    conversationReferencesSupported = false,
  } = props;
  const enabled = isAgentMode && conversationReferencesSupported;
  const conversations = useMemo(
    () =>
      enabled
        ? scopeMentionConversations(mentionableConversations, {
            currentConversationId: conversationId,
            currentWorkdir: workdir,
          })
        : NO_CONVERSATIONS,
    [conversationId, enabled, mentionableConversations, workdir],
  );
  return {
    enabled,
    conversations,
    search: enabled ? searchMentionableConversations : undefined,
  };
}
