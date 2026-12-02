// Run option referenced_roles (capability agent_roles): the roles the user named in this message
// with the @ menu, in the composer or in a WebUI request. The desktop checks every list again
// against its own role table before a run carries it: valid IDs, each once, at most eight,
// enabled roles only. Each entry carries only the ID; K-brain takes names from its own table.

import type { RoleMentionReference } from "@liveagent/ui/lib/chat/mentionReferences";
import { usableRoleMentions } from "@liveagent/ui/lib/chat/useRoleMentions";

export function kbrainReferencedRoles(
  references: readonly RoleMentionReference[] | null | undefined,
): { id: string }[] {
  return usableRoleMentions(references).map(({ id }) => ({ id }));
}
