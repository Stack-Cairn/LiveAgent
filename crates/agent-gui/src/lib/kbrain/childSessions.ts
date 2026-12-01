// Child sessions (capability child_sessions): a conversation started from another one is
// created in K-brain with parent_session_id, and the summaries then carry the parent.

import { hasFrozenCapability, readKBrainHealthResponse } from "@liveagent/ui/lib/kbrain/health";
import { useEffect, useState } from "react";
import { childConversationRelation } from "./childSessionRelations";
import { getKBrainSessionId } from "./mapping";
import { subscribeKBrainRuntimeConnection } from "./runtimeConnection";
import { fetchKBrain } from "./transport";
import { KBRAIN_CHILD_SESSIONS_CAPABILITY, type KBrainSession } from "./types";

export { KBRAIN_CHILD_SESSIONS_CAPABILITY };

/** Deepest nesting K-brain accepts: a root, its children and their children. */
export const MAX_CHILD_DEPTH = 3;

const CAPABILITY_TTL_MS = 30_000;

let capabilityRead: { at: number; value: Promise<boolean> } | null = null;
let watchingConnection = false;

/**
 * Whether the connected backend accepts child sessions. Resolves false when the backend
 * answered without the capability; rejects when the health read failed.
 */
export function readKBrainChildSessionsSupported(): Promise<boolean> {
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
      .then((health) => hasFrozenCapability(health, KBRAIN_CHILD_SESSIONS_CAPABILITY))
      .catch((error: unknown) => {
        // Forget only this read: a newer one may already be cached for a new connection.
        if (capabilityRead === read) capabilityRead = null;
        throw error;
      }),
  };
  capabilityRead = read;
  return read.value;
}

/** Capability child_sessions of the connected backend; false until known or after a failure. */
export function useKBrainChildSessionsSupported(): boolean {
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    let cancelled = false;
    let latestRead = 0;
    const read = () => {
      const sequence = ++latestRead;
      readKBrainChildSessionsSupported().then(
        (next) => {
          if (!cancelled && sequence === latestRead) setSupported(next);
        },
        () => {
          // The entry stays hidden; the next focus or connection change asks again.
          if (!cancelled && sequence === latestRead) setSupported(false);
        },
      );
    };
    read();
    const unsubscribe = subscribeKBrainRuntimeConnection(read);
    window.addEventListener("focus", read);
    return () => {
      cancelled = true;
      unsubscribe();
      window.removeEventListener("focus", read);
    };
  }, []);
  return supported;
}

export type KBrainChildSessionParams = { parent_session_id?: string; origin?: "user" };

/**
 * Fields the create request carries for a conversation started as a child. Throws when the
 * parent has no K-brain session: creating a top-level session instead would silently drop the
 * relation the sidebar already shows.
 */
export function kbrainChildSessionParams(
  conversationId: string,
  baseUrl?: string,
  sessionIdFor: (conversationId: string, baseUrl?: string) => string | undefined = getKBrainSessionId,
): KBrainChildSessionParams {
  const relation = childConversationRelation(conversationId);
  if (!relation) return {};
  const parentSessionId = sessionIdFor(relation.parentId, baseUrl)?.trim();
  if (!parentSessionId) throw new Error("The parent conversation has no K-brain session");
  return { parent_session_id: parentSessionId, origin: relation.origin };
}

/**
 * Checks that K-brain made the session a child of the requested parent. On a mismatch the
 * session just created is deleted so the conversation is not left bound to a wrong session.
 */
export async function verifyKBrainChildSession(
  client: { deleteSession(sessionId: string): Promise<unknown> },
  sent: KBrainChildSessionParams,
  created: Pick<KBrainSession, "id" | "parent_session_id">,
): Promise<void> {
  if (!sent.parent_session_id) return;
  if (created.parent_session_id === sent.parent_session_id) return;
  await client.deleteSession(created.id).catch(() => undefined);
  throw new Error(
    `K-brain did not create the child session under ${sent.parent_session_id} (got ${created.parent_session_id ?? "none"})`,
  );
}
