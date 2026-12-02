// Role mentions (K-brain agent_roles): which roles the composer's @ menu offers, and which of a
// draft's role mentions a send carries as referenced_roles. Both read the host's role table
// (composerRoles): enabled roles only, and only when the backend opens child sessions with a
// role. Every host checks again when it sends; the desktop also checks what a WebUI sends.

import { useMemo } from "react";
import type { MentionComposerRole } from "../../components/chat/MentionComposerModel";
import { roleDisplayText } from "../settings/roles";
import type { Role } from "../settings/types";
import { useConversationCanStartSessions } from "./childSessionActivity";
import { peekComposerRoles, useComposerRoles, usePendingRoleId } from "./composerRoles";
import { normalizeRoleMentionReferences, type RoleMentionReference } from "./mentionReferences";

const NO_ROLES: readonly MentionComposerRole[] = [];

function mentionRole(role: Role): MentionComposerRole {
  return {
    id: role.id,
    name: roleDisplayText(role.name) || role.id,
    description: roleDisplayText(role.description),
    ...(role.avatar ? { avatar: role.avatar } : {}),
    ...(role.model?.model ? { modelLabel: role.model.model } : {}),
    ...(role.access === "readonly" ? { readonly: true } : {}),
  };
}

/**
 * The roles @ can name in a conversation: none outside agent mode, without the capability, or
 * where the model has no StartSession (a read-only role's session, a third-level session, or a
 * new conversation that will be created with a read-only role).
 */
export function useRoleMentions(
  conversationId: string,
  isAgentMode: boolean,
): readonly MentionComposerRole[] {
  const host = useComposerRoles();
  const canStart = useConversationCanStartSessions(conversationId);
  const pendingId = usePendingRoleId(conversationId);
  const pendingReadonly = host.roles.some(
    (role) => role.id === pendingId && role.access === "readonly",
  );
  const enabled =
    isAgentMode && host.supported && host.mentionable === true && canStart && !pendingReadonly;
  return useMemo(
    () => (enabled ? host.roles.filter((role) => role.enabled).map(mentionRole) : NO_ROLES),
    [enabled, host.roles],
  );
}

/**
 * The role mentions a send may carry: valid IDs, each once, at most eight, and only roles the
 * host's table has enabled while the backend can use them. Names come from the table.
 */
export function usableRoleMentions(input: unknown): RoleMentionReference[] {
  const host = peekComposerRoles();
  if (!host.supported || host.mentionable !== true) return [];
  const enabled = new Map(host.roles.filter((role) => role.enabled).map((role) => [role.id, role]));
  return normalizeRoleMentionReferences(input).flatMap((reference) => {
    const role = enabled.get(reference.id);
    return role ? [{ id: role.id, name: roleDisplayText(role.name) || role.id }] : [];
  });
}
