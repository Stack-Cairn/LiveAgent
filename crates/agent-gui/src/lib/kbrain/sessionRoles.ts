// Session roles when K-brain creates a session (capability session_roles). The role picked in a
// new conversation waits in the composer's pending table (@liveagent/ui/lib/chat/composerRoles)
// until the first turn creates the session with it, together with the child-session parent.
// A picked role is never dropped: when it cannot be used the turn fails and the pick stays.
// The created session must carry the role back; a session without it is deleted again, as a
// child created under the wrong parent is.

import "@liveagent/ui/i18n/namespaces/roles";
import { type Locale, t } from "@liveagent/ui/i18n/index";
import { peekComposerRoles, pendingRoleId } from "@liveagent/ui/lib/chat/composerRoles";
import { hasFrozenCapability, readKBrainHealthResponse } from "@liveagent/ui/lib/kbrain/health";
import { readSessionRole, roleDisplayText } from "@liveagent/ui/lib/settings/roles";
import {
  type KBrainChildSessionParams,
  kbrainChildSessionParams,
  verifyKBrainChildSession,
} from "./childSessions";
import { getKBrainSessionId } from "./mapping";
import { subscribeKBrainRuntimeConnection } from "./runtimeConnection";
import { fetchKBrain } from "./transport";
import {
  KBRAIN_SESSION_ROLES_CAPABILITY,
  type KBrainCreateSessionRequest,
  type KBrainSession,
} from "./types";

const CAPABILITY_TTL_MS = 30_000;

let capabilityRead: { at: number; value: Promise<boolean> } | null = null;
let watchingConnection = false;

/** Capability session_roles of the connected backend; rejects when the health read failed. */
function readKBrainSessionRolesSupported(): Promise<boolean> {
  if (!watchingConnection) {
    watchingConnection = true;
    subscribeKBrainRuntimeConnection(() => {
      capabilityRead = null;
    });
  }
  const now = Date.now();
  if (capabilityRead && now - capabilityRead.at < CAPABILITY_TTL_MS) return capabilityRead.value;
  const read: { at: number; value: Promise<boolean> } = {
    at: now,
    value: fetchKBrain("/v1/health")
      .then(readKBrainHealthResponse)
      .then((health) => hasFrozenCapability(health, KBRAIN_SESSION_ROLES_CAPABILITY))
      .catch((error: unknown) => {
        if (capabilityRead === read) capabilityRead = null;
        throw error;
      }),
  };
  capabilityRead = read;
  return read.value;
}

/** A conversation takes a role until its K-brain session exists. */
export function canChooseSessionRole(conversationId: string): boolean {
  return !getKBrainSessionId(conversationId)?.trim();
}

type KBrainCreateSessionParams = KBrainChildSessionParams & { role_id?: string };

/** Error code of a turn refused because its picked role cannot be used. */
export const SESSION_ROLE_UNAVAILABLE = "session_role_unavailable";

/**
 * The picked role cannot be used. The turn fails and the pick stays: a session is never created
 * without the role the user chose; the user removes or changes it.
 */
class SessionRoleUnavailableError extends Error {
  readonly code = SESSION_ROLE_UNAVAILABLE;
}

/**
 * Before a new conversation's first turn: why its picked role cannot be used (the backend has no
 * roles, or the host's table no longer has it enabled), in the user's language; null when it can
 * or nothing was picked. A health read that fails is left to the create request.
 */
export async function sessionRoleProblem(
  conversationId: string,
  locale: Locale,
  deps: { supported?: () => Promise<boolean> } = {},
): Promise<string | null> {
  const roleId = pendingRoleId(conversationId);
  if (!roleId || !canChooseSessionRole(conversationId)) return null;
  const host = peekComposerRoles();
  const role = host.roles.find((item) => item.id === roleId);
  const supported =
    host.supported &&
    (await (deps.supported ?? readKBrainSessionRolesSupported)().catch(() => true));
  if (supported && role?.enabled) return null;
  return t("roles.composer.unavailable", locale).replace(
    "{name}",
    (role && roleDisplayText(role.name)) || roleId,
  );
}

/** The create request's parent and role; a picked role on a backend without roles fails. */
async function kbrainCreateSessionParams(
  conversationId: string,
  baseUrl?: string,
  deps: { supported?: () => Promise<boolean> } = {},
): Promise<KBrainCreateSessionParams> {
  const child = kbrainChildSessionParams(conversationId, baseUrl);
  const roleId = pendingRoleId(conversationId);
  if (!roleId) return child;
  if (!(await (deps.supported ?? readKBrainSessionRolesSupported)())) {
    throw new SessionRoleUnavailableError(
      `The role ${roleId} was picked, but the backend has no session roles now. The message was not sent with a role; remove the role to send without it, or connect a backend with roles.`,
    );
  }
  return { ...child, role_id: roleId };
}

/** A 400 that names the role: it was deleted, disabled or its ID is not valid. */
function isRoleRejection(error: unknown, roleId: string): boolean {
  const { status, message } = (error ?? {}) as { status?: number; message?: string };
  return (
    status === 400 &&
    typeof message === "string" &&
    (message.includes(`"${roleId}"`) || message.includes("role_id"))
  );
}

/**
 * Creates the session for a conversation's first turn with its parent and role, and checks
 * that K-brain kept both. A refused role stays picked: the turn fails, and the user removes the
 * role or picks another before sending again.
 */
export async function createKBrainSessionFor(
  client: {
    createSession(input: KBrainCreateSessionRequest): Promise<KBrainSession>;
    deleteSession(sessionId: string): Promise<unknown>;
  },
  conversationId: string,
  baseUrl: string | undefined,
  input: Omit<KBrainCreateSessionRequest, keyof KBrainCreateSessionParams>,
  deps: { supported?: () => Promise<boolean> } = {},
): Promise<KBrainSession> {
  const sent = await kbrainCreateSessionParams(conversationId, baseUrl, deps);
  let created: KBrainSession;
  try {
    created = await client.createSession({ ...input, ...sent });
  } catch (error) {
    if (!sent.role_id || !isRoleRejection(error, sent.role_id)) throw error;
    throw new SessionRoleUnavailableError(
      `The role ${sent.role_id} is no longer available (${(error as Error).message}). The role is still picked; remove it or choose another, then send again.`,
    );
  }
  await verifyKBrainChildSession(client, sent, created);
  if (sent.role_id && readSessionRole(created.role)?.id !== sent.role_id) {
    const got = readSessionRole(created.role)?.id ?? "none";
    const deleted = await client.deleteSession(created.id).then(
      () => true,
      () => false,
    );
    // Either way the session is not attached to this conversation.
    throw new Error(
      deleted
        ? `K-brain did not create the session with the role ${sent.role_id} (got ${got})`
        : `K-brain did not create the session with the role ${sent.role_id} (got ${got}), and deleting it failed: session ${created.id} is left in K-brain without this conversation. Delete it from the session list.`,
    );
  }
  return created;
}
