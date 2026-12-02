// The structured mentions a send takes from its draft: conversations the run may read and roles
// the user named. Paste and similar paths can leave a draft with duplicates, too many or a
// self-reference; the send boundary normalizes both lists, as the Gateway queue path does.

import type { MentionComposerDraft } from "@liveagent/ui/components/chat/MentionComposer";
import {
  normalizeConversationMentionReferences,
  normalizeRoleMentionReferences,
} from "@liveagent/ui/lib/chat/mentionReferences";

export function draftMentionReferences(
  draft: MentionComposerDraft | null | undefined,
  conversationId: string,
) {
  return {
    referencedConversations: normalizeConversationMentionReferences(
      draft?.conversationMentions ?? [],
      conversationId,
    ),
    referencedRoles: normalizeRoleMentionReferences(draft?.roleMentions),
  };
}
