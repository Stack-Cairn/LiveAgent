// Session roles when K-brain creates a session (capability session_roles). The role picked in a
// new conversation waits in the composer's pending table (@liveagent/ui/lib/chat/composerRoles)
// until the first turn creates the session with it, together with the child-session parent.
// The created session must carry the role back; a session without it is deleted again, as a
// child created under the wrong parent is.

import { pendingRoleId, setPendingRole } from "@liveagent/ui/lib/chat/composerRoles";
import { hasFrozenCapability, readKBrainHealthResponse } from "@liveagent/ui/lib/kbrain/health";
import { readSessionRole } from "@liveagent/ui/lib/settings/roles";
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

/**
 * The create request's parent and role. A pending role is dropped when the backend no longer
 * has roles: the session is then created as before roles existed.
 */
async function kbrainCreateSessionParams(
  conversationId: string,
  baseUrl?: string,
  deps: { supported?: () => Promise<boolean> } = {},
): Promise<KBrainCreateSessionParams> {
  const child = kbrainChildSessionParams(conversationId, baseUrl);
  const roleId = pendingRoleId(conversationId);
  if (!roleId) return child;
  if (!(await (deps.supported ?? readKBrainSessionRolesSupported)())) {
    setPendingRole(conversationId, null);
    return child;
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
 * that K-brain kept both. A refused role is dropped from the conversation so the next send
 * can go without it (or with another pick).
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
    setPendingRole(conversationId, null);
    throw new Error(
      `The role ${sent.role_id} is no longer available (${(error as Error).message}). The role was cleared; choose one again or send without it.`,
    );
  }
  await verifyKBrainChildSession(client, sent, created);
  if (sent.role_id && readSessionRole(created.role)?.id !== sent.role_id) {
    await client.deleteSession(created.id).catch(() => undefined);
    throw new Error(
      `K-brain did not create the session with the role ${sent.role_id} (got ${readSessionRole(created.role)?.id ?? "none"})`,
    );
  }
  return created;
}
