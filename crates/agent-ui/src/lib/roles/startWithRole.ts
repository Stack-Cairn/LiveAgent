// "Start a conversation with this role" from the roles page: the host opens a new draft and the
// role becomes the draft's pending role, which the composer's role picker shows and the first
// message creates the session with. A role that cannot be used (no backend roles, deleted,
// disabled) starts nothing, so a conversation is never opened without the role the user chose.
import { peekComposerRoles, setPendingRole } from "../chat/composerRoles";

type RoleStartProblem = "unsupported" | "missing" | "disabled";

/** Why the role cannot start a conversation now, from the host's published role table. */
function roleStartProblem(roleId: string): RoleStartProblem | null {
  const host = peekComposerRoles();
  if (!host.supported) return "unsupported";
  const role = host.roles.find((item) => item.id === roleId);
  if (!role) return "missing";
  return role.enabled ? null : "disabled";
}

/** Opens a new draft with the role picked; false when the role cannot be used. */
export function startConversationWithRole(
  roleId: string,
  host: {
    /** Brings the chat view forward. */
    showChat: () => void;
    /** Opens a blank draft and returns its ID. */
    startConversation: () => string;
    focusComposer: () => void;
  },
): boolean {
  if (roleStartProblem(roleId)) return false;
  host.showChat();
  const conversationId = host.startConversation().trim();
  if (!conversationId) return false;
  setPendingRole(conversationId, roleId);
  // The chat view is shown on the next frame; focus the composer once it is there.
  const frame =
    typeof requestAnimationFrame === "function"
      ? requestAnimationFrame
      : (callback: () => void) => setTimeout(callback, 0);
  frame(() => frame(() => host.focusComposer()));
  return true;
}
