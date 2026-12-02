// The structured mentions a send takes from its draft: conversations the run may read and roles
// the user named. Paste and similar paths can leave a draft with duplicates, too many or a
// self-reference; the send boundary normalizes both lists, as the Gateway queue path does.

import type { MentionComposerDraft } from "@liveagent/ui/components/chat/MentionComposer";
import {
  normalizeConversationMentionReferences,
  normalizeRoleMentionReferences,
} from "@liveagent/ui/lib/chat/mentionReferences";
import { setUserMessageNamedRoleIds } from "@liveagent/ui/lib/chat/uploadedFiles";
import { usableRoleMentions } from "@liveagent/ui/lib/chat/useRoleMentions";
import { rememberNamedRoles } from "../../../lib/kbrain/namedRoles";

/**
 * `referencedRoles` is the normalized request; the run checks it against the role table.
 * `namesRoles`: the run can name roles (agent mode outside plan mode). `namedRoles` are then the
 * ones it names (this window's enabled roles while the backend can use them, as the run's own
 * check), and `droppedRoles` the requested ones this window's table refused, for the WebUI that
 * asked.
 */
export function draftMentionReferences(
  draft: MentionComposerDraft | null | undefined,
  conversationId: string,
  namesRoles = false,
) {
  const referencedRoles = normalizeRoleMentionReferences(draft?.roleMentions);
  const namedRoles = namesRoles ? usableRoleMentions(referencedRoles) : [];
  const named = new Set(namedRoles.map((role) => role.id));
  return {
    referencedConversations: normalizeConversationMentionReferences(
      draft?.conversationMentions ?? [],
      conversationId,
    ),
    referencedRoles,
    namedRoles,
    droppedRoles: namesRoles ? referencedRoles.filter((role) => !named.has(role.id)) : [],
  };
}

/** Records on a new user message the roles its run names, so only their tokens show as chips. */
export function recordNamedRoles<T extends { id?: string }>(
  message: T,
  mentions: ReturnType<typeof draftMentionReferences>,
): T {
  const ids = mentions.namedRoles.map((role) => role.id);
  setUserMessageNamedRoleIds(message, ids);
  // K-brain's history does not keep them; the transcript rebuilt from it gets them back.
  if (message.id) rememberNamedRoles(message.id, ids);
  return message;
}
