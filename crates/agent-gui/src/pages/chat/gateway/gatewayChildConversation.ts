// A WebUI request may start a child conversation (ChatRequest.parent_conversation_id). The
// desktop owns the K-brain session, so it records the relation before the first turn creates
// the session, or refuses the request when the backend has no child_sessions capability.

import { setPendingRole } from "@liveagent/ui/lib/chat/composerRoles";
import { recordChildConversation } from "../../../lib/kbrain/childSessionRelations";
import { readKBrainChildSessionsSupported } from "../../../lib/kbrain/childSessions";
import { getKBrainSessionId } from "../../../lib/kbrain/mapping";
import { sessionRoleProblem } from "../../../lib/kbrain/sessionRoles";

/** Error code the WebUI reads to hide its child-session entry for the connection. */
export const GATEWAY_CHILD_SESSIONS_UNSUPPORTED = "child_sessions_unsupported";
export const GATEWAY_CHILD_SESSIONS_UNSUPPORTED_MESSAGE =
  "The connected K-brain does not support child sessions.";

export type GatewayChildConversationDeps = {
  readSupported?: () => Promise<boolean>;
  sessionIdFor?: (conversationId: string) => string | undefined;
  record?: (conversationId: string, parentId: string) => void;
};

/**
 * "none": the request starts no child (no parent, or the conversation already has a K-brain
 * session and its parent can no longer change). "recorded": the first turn will create the
 * session under the parent. "unsupported": the caller refuses the request without sending.
 * A failed capability read rejects, so the caller reports a runtime error instead of telling
 * the WebUI to hide the entry for good.
 */
export async function prepareGatewayChildConversation(
  conversationId: string,
  parentConversationId: string | undefined,
  deps: GatewayChildConversationDeps = {},
): Promise<"none" | "recorded" | "unsupported"> {
  const id = conversationId.trim();
  const parentId = parentConversationId?.trim() ?? "";
  if (!id || !parentId || parentId === id) return "none";
  const sessionIdFor = deps.sessionIdFor ?? ((value: string) => getKBrainSessionId(value));
  if (sessionIdFor(id)) return "none";
  const supported = await (deps.readSupported ?? readKBrainChildSessionsSupported)();
  if (!supported) return "unsupported";
  (deps.record ?? recordChildConversation)(id, parentId);
  return "recorded";
}

/**
 * A WebUI request may also pick the new conversation's role (ChatRequest.role_id). It waits in
 * the pending table like a role picked here; the first turn creates the session with it. A
 * conversation that has a session keeps its role.
 */
export function prepareGatewayConversationRole(
  conversationId: string,
  roleId: string | undefined,
  sessionIdFor: (conversationId: string) => string | undefined = (value) =>
    getKBrainSessionId(value),
): void {
  const id = conversationId.trim();
  const role = roleId?.trim() ?? "";
  if (!id || !role || sessionIdFor(id)) return;
  setPendingRole(id, role);
}

/**
 * Why the role a WebUI request picked cannot be used (the backend has no roles, or the role is
 * deleted or disabled), or null. The caller then refuses the request unsent with
 * SESSION_ROLE_UNAVAILABLE, so the WebUI keeps its draft and its pick; the pick here is dropped.
 */
export async function gatewayConversationRoleProblem(
  conversationId: string,
  roleId: string | undefined,
  problem: typeof sessionRoleProblem = sessionRoleProblem,
): Promise<string | null> {
  const id = conversationId.trim();
  if (!id || !roleId?.trim()) return null;
  const reason = await problem(id, "en-US");
  if (reason) setPendingRole(id, null);
  return reason;
}
