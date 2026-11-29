import type { SidebarStore } from "@liveagent/ui/lib/sidebar/store";
import type { ChatHistorySummary } from "../../../lib/chat/history/chatHistory";
import { isAutoConversationTitle } from "../../../lib/chat/page/chatPageHelpers";

/**
 * Writing a generated conversation title to K-brain.
 *
 * The title job usually resolves while the first turn is still running, but
 * K-brain creates the session lazily inside that turn ("session mapping not
 * found" until then) and answers `PATCH /v1/sessions/{id}` with a title by 409
 * while the session has an active turn, a run elsewhere or queued work. A
 * single attempt therefore fails silently and the sidebar falls back to
 * K-brain's own title after the next history sync. One loop per conversation
 * retries with growing delays until the write lands, the user renames the
 * conversation, the conversation disappears, or the cap is reached.
 */

export type ConversationTitleSyncOutcome =
  | { kind: "done" }
  /** `failure` is logged; a stop without it (manual rename, deleted row, no title) is silent. */
  | { kind: "stop"; failure?: string }
  | { kind: "retry"; reason: string; retryAfterMs?: number };

export type ConversationTitleSyncAttempt = (context: {
  attempt: number;
  /** A newer persist of the same title job asked for an immediate attempt. */
  forced: boolean;
  /**
   * True once the loop was cancelled (conversation deleted) or superseded by a
   * newer title job; checked after every await before writing anything.
   */
  isCancelled: () => boolean;
  /**
   * Claims the conversation's local snapshot mark before the attempt sets it to
   * Number.MAX_SAFE_INTEGER. The newest claim per conversation owns the mark; a
   * superseded attempt checks `owns()` before lifting it. Absent outside the registry.
   */
  claimSnapshotMark?: () => ConversationTitleSyncMarkClaim;
}) => Promise<ConversationTitleSyncOutcome>;

export type ConversationTitleSyncMarkClaim = { owns(): boolean; release(): void };

const UNSHARED_MARK_CLAIM: ConversationTitleSyncMarkClaim = { owns: () => true, release: () => {} };

export type ConversationTitleSyncTimer = {
  setTimeout(callback: () => void, delayMs: number): unknown;
  clearTimeout(handle: unknown): void;
  now(): number;
};

export type ConversationTitleSyncPolicy = {
  initialDelayMs: number;
  maxDelayMs: number;
  maxAttempts: number;
  maxTotalMs: number;
};

export type ConversationTitleSyncLogger = (
  message: string,
  details: Record<string, unknown>,
) => void;

// 2 s, 4 s, 8 s, 16 s, 32 s, then every 60 s: 16 attempts span about 11 minutes,
// which covers a long first turn with background subagents or queued input.
export const DEFAULT_CONVERSATION_TITLE_SYNC_POLICY: ConversationTitleSyncPolicy = {
  initialDelayMs: 2_000,
  maxDelayMs: 60_000,
  maxAttempts: 16,
  maxTotalMs: 12 * 60_000,
};

const defaultTimer: ConversationTitleSyncTimer = {
  setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
  clearTimeout: (handle) => globalThis.clearTimeout(handle as ReturnType<typeof setTimeout>),
  now: () => Date.now(),
};

const defaultLogger: ConversationTitleSyncLogger = (message, details) => {
  console.warn(message, details);
};

/** Delay before the attempt that follows `failedAttempts` failures. */
export function conversationTitleSyncDelay(
  policy: ConversationTitleSyncPolicy,
  failedAttempts: number,
  retryAfterMs?: number,
) {
  const exponent = Math.max(0, failedAttempts - 1);
  const base = Math.min(policy.initialDelayMs * 2 ** exponent, policy.maxDelayMs);
  if (typeof retryAfterMs !== "number" || !Number.isFinite(retryAfterMs)) return base;
  return Math.min(Math.max(base, retryAfterMs), policy.maxDelayMs);
}

/**
 * Whether a failed K-brain title write can succeed later: the session does not
 * exist yet, it is busy (409 active turn / external run / queued work), or the
 * backend connection is being (re)established.
 */
export function classifyConversationTitleSyncError(error: unknown): {
  retryable: boolean;
  reason: string;
  retryAfterMs?: number;
} {
  const message = error instanceof Error ? error.message : String(error);
  const details = (error ?? {}) as { status?: unknown; code?: unknown; retryAfterMs?: unknown };
  const status = typeof details.status === "number" ? details.status : undefined;
  const retryAfterMs = typeof details.retryAfterMs === "number" ? details.retryAfterMs : undefined;
  const reason = status === undefined ? message : `HTTP ${status}: ${message}`;
  const retryable =
    status === 409 ||
    /K-brain session mapping not found/.test(message) ||
    details.code === "KBRAIN_TRANSPORT_UNAVAILABLE" ||
    message === "K-brain backend connection is not ready";
  return retryAfterMs === undefined ? { retryable, reason } : { retryable, reason, retryAfterMs };
}

type RetryLoop = {
  token: unknown;
  attempt: ConversationTitleSyncAttempt;
  attempts: number;
  startedAt: number;
  timer: unknown;
  hasTimer: boolean;
  running: boolean;
  kickPending: boolean;
  cancelled: boolean;
};

export type ConversationTitleSyncRegistry = ReturnType<typeof createConversationTitleSyncRegistry>;

export function createConversationTitleSyncRegistry(
  options: {
    timer?: ConversationTitleSyncTimer;
    policy?: ConversationTitleSyncPolicy;
    log?: ConversationTitleSyncLogger;
  } = {},
) {
  const timer = options.timer ?? defaultTimer;
  const policy = options.policy ?? DEFAULT_CONVERSATION_TITLE_SYNC_POLICY;
  const log = options.log ?? defaultLogger;
  const loops = new Map<string, RetryLoop>();
  // Title jobs whose loop already ended for good (written, or a manual rename
  // won); later persists of the same job must not write the title again.
  const settled = new Map<string, unknown>();
  // The attempt (of any loop) that last set a conversation's snapshot mark to MAX.
  const markOwners = new Map<string, object>();
  const claimSnapshotMark = (conversationId: string): ConversationTitleSyncMarkClaim => {
    const claim = {};
    markOwners.set(conversationId, claim);
    return {
      owns: () => markOwners.get(conversationId) === claim,
      release: () => {
        if (markOwners.get(conversationId) === claim) markOwners.delete(conversationId);
      },
    };
  };

  const clearTimer = (loop: RetryLoop) => {
    if (!loop.hasTimer) return;
    timer.clearTimeout(loop.timer);
    loop.timer = undefined;
    loop.hasTimer = false;
  };

  const finish = (conversationId: string, loop: RetryLoop, settledForGood: boolean) => {
    loop.cancelled = true;
    clearTimer(loop);
    if (loops.get(conversationId) === loop) loops.delete(conversationId);
    if (settledForGood) settled.set(conversationId, loop.token);
  };

  const run = async (conversationId: string, loop: RetryLoop, forced: boolean): Promise<void> => {
    if (loop.cancelled) return;
    if (loop.running) {
      if (forced) loop.kickPending = true;
      return;
    }
    clearTimer(loop);
    loop.running = true;
    loop.attempts += 1;
    let outcome: ConversationTitleSyncOutcome;
    try {
      outcome = await loop.attempt({
        attempt: loop.attempts,
        forced,
        isCancelled: () => loop.cancelled,
        claimSnapshotMark: () => claimSnapshotMark(conversationId),
      });
    } catch (error) {
      outcome = { kind: "stop", failure: error instanceof Error ? error.message : String(error) };
    }
    loop.running = false;
    if (loop.cancelled) return;
    if (outcome.kind === "done") {
      finish(conversationId, loop, true);
      return;
    }
    if (outcome.kind === "stop") {
      if (outcome.failure) {
        log("conversation title sync failed", {
          conversationId,
          attempts: loop.attempts,
          reason: outcome.failure,
        });
      }
      finish(conversationId, loop, true);
      return;
    }
    const delayMs = conversationTitleSyncDelay(policy, loop.attempts, outcome.retryAfterMs);
    const elapsedMs = timer.now() - loop.startedAt;
    if (loop.attempts >= policy.maxAttempts || elapsedMs + delayMs > policy.maxTotalMs) {
      log("conversation title sync gave up", {
        conversationId,
        attempts: loop.attempts,
        elapsedMs,
        reason: outcome.reason,
      });
      // Not settled: a later persist of the same job (the end of a very long
      // turn) may start a fresh loop.
      finish(conversationId, loop, false);
      return;
    }
    if (loop.kickPending) {
      loop.kickPending = false;
      void run(conversationId, loop, true);
      return;
    }
    loop.hasTimer = true;
    loop.timer = timer.setTimeout(() => {
      loop.timer = undefined;
      loop.hasTimer = false;
      void run(conversationId, loop, false);
    }, delayMs);
  };

  return {
    /**
     * Starts the loop for `token` (one title job). The same token again wakes a
     * waiting loop for an immediate attempt; a different token supersedes it.
     */
    schedule(conversationId: string, token: unknown, attempt: ConversationTitleSyncAttempt) {
      const current = loops.get(conversationId);
      if (current && current.token === token) {
        void run(conversationId, current, true);
        return;
      }
      if (!current && settled.get(conversationId) === token) return;
      if (current) finish(conversationId, current, false);
      settled.delete(conversationId);
      const loop: RetryLoop = {
        token,
        attempt,
        attempts: 0,
        startedAt: timer.now(),
        timer: undefined,
        hasTimer: false,
        running: false,
        kickPending: false,
        cancelled: false,
      };
      loops.set(conversationId, loop);
      void run(conversationId, loop, false);
    },
    cancel(conversationId: string) {
      const current = loops.get(conversationId);
      if (current) finish(conversationId, current, false);
      settled.delete(conversationId);
    },
    isActive(conversationId: string) {
      return loops.has(conversationId);
    },
  };
}

// summaryForSession (lib/kbrain/history.ts) shows this for a session K-brain
// has not titled yet; it is a placeholder, never a user rename.
const KBRAIN_UNTITLED_SESSION_TITLE = "K-brain session";

export type KBrainTitleSyncAttemptParams = {
  conversationId: string;
  titlePromise: Promise<string | null>;
  /**
   * Titles that still count as automatic: the title stored by this persist,
   * the first-message fallback, the pending placeholder, K-brain's own title
   * for the prompt as sent (buildKBrainSessionFallbackTitle). The resolved title
   * and K-brain's untitled placeholder are added automatically.
   */
  automaticTitles: readonly (string | null | undefined)[];
  /**
   * Written instead when the title job yields no title (model error, abort,
   * offline), so K-brain's raw first-message title does not stay. Same rules:
   * only while the row still shows an automatic title, once it can be written.
   */
  readableFallbackTitle?: string | null;
  sidebarStore: Pick<SidebarStore, "peek" | "upsertLocal">;
  isConversationRunning?: (conversationId: string) => boolean;
  markLocalHistorySnapshotSynced: (conversationId: string, updatedAt: number) => void;
  renameChatHistory: (conversationId: string, title: string) => Promise<ChatHistorySummary>;
};

/** One attempt at writing the resolved title of a title job to K-brain. */
export function createKBrainTitleSyncAttempt(
  params: KBrainTitleSyncAttemptParams,
): ConversationTitleSyncAttempt {
  const {
    conversationId,
    titlePromise,
    automaticTitles,
    readableFallbackTitle,
    sidebarStore,
    isConversationRunning,
    markLocalHistorySnapshotSynced,
    renameChatHistory,
  } = params;
  return async ({ forced, isCancelled, claimSnapshotMark }) => {
    const generatedTitle = await titlePromise.catch(() => null);
    // Deleted or superseded while waiting: write nothing, not even the fallback.
    if (isCancelled()) return { kind: "stop" };
    const resolvedTitle = generatedTitle || readableFallbackTitle?.trim() || null;
    if (!resolvedTitle) return { kind: "stop" };

    // Re-checked before every attempt: the row may be gone, or renamed by the
    // user. A history sync can replace the stored title with K-brain's own
    // first-message title, which isAutoConversationTitle still treats as
    // automatic; the generated title shown locally counts as automatic too.
    const currentItem = sidebarStore.peek(conversationId);
    if (!currentItem) return { kind: "stop" };
    if (
      !isAutoConversationTitle(currentItem.title, [
        ...automaticTitles,
        resolvedTitle,
        KBRAIN_UNTITLED_SESSION_TITLE,
      ])
    ) {
      return { kind: "stop" };
    }

    if (currentItem.isPending) {
      // K-brain does not list the conversation yet; show the title locally and
      // write it once the row is a real history row.
      if (currentItem.title !== resolvedTitle) {
        sidebarStore.upsertLocal({ ...currentItem, title: resolvedTitle, updatedAt: Date.now() });
      }
      return { kind: "retry", reason: "conversation row is still pending" };
    }

    // A running local turn always gets 409; only a newer persist of the same
    // job (turn end, stop, error) forces the attempt through.
    if (!forced && isConversationRunning?.(conversationId) === true) {
      return { kind: "retry", reason: "conversation turn is running" };
    }

    // Invariant: the MAX_SAFE_INTEGER mark (the history sync must not reload over the
    // rename in flight) is lifted on every exit of this attempt, to the summary's
    // updatedAt when the PATCH landed on a row that still exists and to -1 otherwise,
    // unless a newer attempt claimed the mark meanwhile; that attempt then lifts it.
    const markClaim = claimSnapshotMark?.() ?? UNSHARED_MARK_CLAIM;
    const releaseMark = (updatedAt: number) => {
      if (markClaim.owns()) markLocalHistorySnapshotSynced(conversationId, updatedAt);
      markClaim.release();
    };
    markLocalHistorySnapshotSynced(conversationId, Number.MAX_SAFE_INTEGER);
    try {
      const summary = await renameChatHistory(conversationId, resolvedTitle);
      // Deleted or superseded while the PATCH was in flight: writing the summary
      // back would resurrect the row or overwrite the newer job's bookkeeping.
      if (isCancelled() || !sidebarStore.peek(conversationId)) {
        releaseMark(sidebarStore.peek(conversationId) ? summary.updatedAt : -1);
        return { kind: "stop" };
      }
      releaseMark(summary.updatedAt);
      sidebarStore.upsertLocal({ ...summary, isPending: undefined });
      return { kind: "done" };
    } catch (error) {
      releaseMark(-1);
      if (isCancelled()) return { kind: "stop" };
      const failure = classifyConversationTitleSyncError(error);
      if (!failure.retryable) return { kind: "stop", failure: failure.reason };
      return failure.retryAfterMs === undefined
        ? { kind: "retry", reason: failure.reason }
        : { kind: "retry", reason: failure.reason, retryAfterMs: failure.retryAfterMs };
    }
  };
}
