// Following a K-brain run the desktop did not start: a child session's task (started by the
// parent's StartSession call), the parent's run that takes a child's report, or a turn still
// running after the desktop restarted. The run is
// shown through the normal send pipeline in follow mode, so approvals, the running mark,
// notifications and the Gateway mirror behave as for a turn sent here.

import { parseStartSessionResult } from "@liveagent/ui/lib/chat/startSession";
import { createKBrainClient } from "../../../lib/kbrain/client";
import { ensureKBrainConversationId } from "../../../lib/kbrain/mapping";

/** What ChatPage lends the follower; registered by useFollowActiveRuns. */
export type FollowRunHost = {
  /** The conversation has a turn here (sending, or a stop still settling). */
  isRunning: (conversationId: string) => boolean;
  /** Loads the conversation's latest history into the runtime cache without showing it. */
  load: (conversationId: string) => Promise<string>;
  /** Runs the follow-only turn; resolves when it ended. */
  follow: (conversationId: string, clientRequestId: string) => Promise<boolean>;
  /**
   * Whether K-brain is running this request in the session right now (its summary's
   * active_run). Not a run lookup: K-brain answers that for ended runs too, and attaching to one
   * replays it from the start (notifications, hooks and the Gateway mirror again).
   */
  runIsActive?: (sessionId: string, clientRequestId: string) => Promise<boolean>;
};

type FollowRunOutcome = "followed" | "duplicate" | "busy" | "ended" | "unavailable" | "failed";

let host: FollowRunHost | null = null;
// Runs being followed, and runs already followed: a run is never followed twice, so a stale
// summary arriving after the turn ended cannot replay it.
const following = new Set<string>();
const settled = new Set<string>();
const SETTLED_LIMIT = 500;

export function setFollowRunHost(next: FollowRunHost | null) {
  host = next;
}

function remember(key: string) {
  settled.add(key);
  if (settled.size <= SETTLED_LIMIT) return;
  const oldest = settled.values().next().value;
  if (oldest !== undefined) settled.delete(oldest);
}

async function kbrainRunIsActive(sessionId: string, clientRequestId: string) {
  const session = await createKBrainClient().getSession(sessionId);
  return session.active_run?.client_request_id?.trim() === clientRequestId;
}

/**
 * Attaches to a K-brain run: maps the session to its conversation, loads its history without
 * switching to it, and runs the follow-only turn. A run already followed, or a conversation
 * with a turn of its own here, is left alone. A run K-brain is no longer running (it ended,
 * e.g. a child's task replayed from a restarted parent's StartSession result) only reconciles
 * the history once.
 */
export async function followKBrainRun(
  input: { kbrainSessionId: string; clientRequestId: string },
  target: FollowRunHost | null = host,
): Promise<FollowRunOutcome> {
  const sessionId = input.kbrainSessionId.trim();
  const clientRequestId = input.clientRequestId.trim();
  if (!target || !sessionId || !clientRequestId) return "unavailable";
  const key = `${sessionId}\0${clientRequestId}`;
  if (following.has(key) || settled.has(key)) return "duplicate";
  const conversationId = ensureKBrainConversationId(sessionId);
  if (target.isRunning(conversationId)) return "busy";
  following.add(key);
  try {
    const active = await (target.runIsActive ?? kbrainRunIsActive)(sessionId, clientRequestId);
    if (!active) {
      await target.load(conversationId);
      remember(key);
      return "ended";
    }
    const loaded = await target.load(conversationId);
    if (target.isRunning(loaded)) return "busy";
    if (!(await target.follow(loaded, clientRequestId))) return "failed";
    remember(key);
    return "followed";
  } catch (error) {
    console.warn("following a K-brain run failed", error);
    return "failed";
  } finally {
    following.delete(key);
  }
}

/**
 * Follows the run a child's run end started in its parent to take its report (terminal event
 * `parent_run`). The sidebar's active_run and the restart re-attach reach the same run; the
 * shared key makes whichever comes second a duplicate.
 */
export function followParentRun(ref: { sessionId: string; clientRequestId: string }) {
  void followKBrainRun({ kbrainSessionId: ref.sessionId, clientRequestId: ref.clientRequestId });
}

/** Follows the child session a StartSession result started; other results are ignored. */
export function followStartedChildSession(result: { content: ReadonlyArray<unknown> }) {
  const text = result.content
    .map((part) =>
      part && typeof part === "object" && (part as { type?: unknown }).type === "text"
        ? String((part as { text?: unknown }).text ?? "")
        : "",
    )
    .join("");
  const started = parseStartSessionResult(text);
  // A repeated call names a child started (and followed) by the first one.
  if (!started || started.alreadyStarted) return;
  void followKBrainRun({
    kbrainSessionId: started.sessionId,
    clientRequestId: started.clientRequestId,
  });
}
