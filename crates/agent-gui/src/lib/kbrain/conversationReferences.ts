// Run option referenced_conversations (capability conversation_references): the earlier
// conversations a prompt links to, mapped to their K-brain sessions so the run can offer the
// read-only ReadConversation tool for them.

import {
  type ConversationMentionReference,
  KBRAIN_CONVERSATION_REFERENCES_CAPABILITY,
  normalizeConversationMentionReferences,
} from "@liveagent/ui/lib/chat/mentionReferences";
import { hasFrozenCapability, readKBrainHealthResponse } from "@liveagent/ui/lib/kbrain/health";
import { useEffect, useState } from "react";
import { getKBrainSessionId } from "./mapping";
import { subscribeKBrainRuntimeConnection } from "./runtimeConnection";
import { fetchKBrain } from "./transport";
import type { KBrainReferencedConversation } from "./types";

const CAPABILITY_TTL_MS = 30_000;

/**
 * The run option for a turn's conversation references: normalized and capped like the
 * composer, without the current conversation, and without references that have no K-brain
 * session in the connected backend (the model would have nothing to read).
 */
export function kbrainReferencedConversations(
  references: readonly ConversationMentionReference[] | null | undefined,
  currentConversationId: string,
  sessionIdFor: (conversationId: string) => string | undefined = (id) => getKBrainSessionId(id),
): KBrainReferencedConversation[] {
  const result: KBrainReferencedConversation[] = [];
  for (const reference of normalizeConversationMentionReferences(
    references,
    currentConversationId,
  )) {
    const sessionId = sessionIdFor(reference.id)?.trim();
    if (!sessionId) continue;
    result.push({ id: reference.id, session_id: sessionId, title: reference.title });
  }
  return result;
}

let capabilityRead: { at: number; value: Promise<boolean> } | null = null;
let watchingConnection = false;

/**
 * Whether the connected backend reads referenced conversations. Resolves false only when
 * the backend answered without the capability (an older backend); rejects when the health
 * read itself failed, so the caller can retry instead of treating the backend as old.
 */
export function readKBrainConversationReferencesSupported(): Promise<boolean> {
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
      .then((health) => hasFrozenCapability(health, KBRAIN_CONVERSATION_REFERENCES_CAPABILITY))
      .catch((error: unknown) => {
        // Forget only this read: a newer one may already be cached for a new connection.
        if (capabilityRead === read) capabilityRead = null;
        throw error;
      }),
  };
  capabilityRead = read;
  return read.value;
}

/** Delays between retries after failed health reads; the last one repeats. */
const RETRY_DELAYS_MS = [2_000, 5_000, 15_000, 30_000];

/** Capability conversation_references of the connected backend; false until known. */
export function useKBrainConversationReferencesSupported(): boolean {
  const [supported, setSupported] = useState(false);
  useEffect(() => {
    let cancelled = false;
    // Only the latest read decides: one started for a replaced connection may settle last.
    let latestRead = 0;
    let failures = 0;
    // Whether the shown answer came from the current connection; a failed read keeps it.
    let answerIsCurrent = false;
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const clearRetry = () => {
      if (retryTimer !== undefined) clearTimeout(retryTimer);
      retryTimer = undefined;
    };
    const read = () => {
      clearRetry();
      const sequence = ++latestRead;
      readKBrainConversationReferencesSupported().then(
        (next) => {
          if (cancelled || sequence !== latestRead) return;
          failures = 0;
          answerIsCurrent = true;
          setSupported(next);
        },
        () => {
          if (cancelled || sequence !== latestRead) return;
          if (!answerIsCurrent) setSupported(false);
          const delay = RETRY_DELAYS_MS[Math.min(failures, RETRY_DELAYS_MS.length - 1)];
          failures += 1;
          retryTimer = setTimeout(read, delay);
        },
      );
    };
    const onConnectionChange = () => {
      failures = 0;
      answerIsCurrent = false;
      read();
    };
    // Coming back to the window re-asks; within the cache TTL this costs no request.
    const onFocus = () => read();
    read();
    const unsubscribe = subscribeKBrainRuntimeConnection(onConnectionChange);
    window.addEventListener("focus", onFocus);
    return () => {
      cancelled = true;
      clearRetry();
      unsubscribe();
      window.removeEventListener("focus", onFocus);
    };
  }, []);
  return supported;
}
