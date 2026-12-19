import { resolveStreamingRenderDelay } from "@liveagent/ui/lib/chat/streamingRenderPolicy";
import { readTurnErrorDetail } from "@liveagent/ui/lib/chat/turnError";
import { recordTurnFailure } from "@liveagent/ui/lib/diagnostics/turnFailures";
import type { HistoryMessageRef } from "@/lib/chat/conversationState";
import type {
  ConversationStreamEvent,
  ConversationSubscribeResult,
  StreamRunActivity,
} from "@/lib/chat/stream/streamTypes";
import { readEventRunId, readEventSeq, readEventTime } from "@/lib/chat/stream/streamTypes";
import { type ChatEntry, normalizeLiveUploadedFiles, readHistoryMessageRef } from "@/lib/chatUi";
import type { ChatEvent } from "@/lib/gatewayTypes";
import {
  absorbTrajectoryChatEvent,
  noteLiveUsageReport,
  resetLiveTrajectoryForRebase,
} from "@/lib/trajectory/liveTrajectory";

import { alignHistory } from "./historyAlignment";
import {
  namedRolesField,
  normalizeLiveConversationReferences,
  readUserMessageRoles,
  withUserMessageRoles,
} from "./liveUserMessage";
import {
  buildRowsFromEntries,
  buildTurnRows,
  dedupeRowKeys,
  normalizeSettledRowRounds,
} from "./rows";
import {
  applyEventToTurn,
  createTurn,
  entryErrorText,
  optimisticUserEntryId,
  rebuildTurnFromSnapshot,
  seededUserEntryId,
} from "./turnReducer";
import type {
  HistoryApplyMode,
  ManualCompactionResult,
  RetryAttemptRecord,
  TranscriptRow,
  TranscriptSnapshot,
  Turn,
  UserChatEntry,
} from "./types";

// One transcript store per conversation, built on two structures:
//
//   historyEntries — the parsed persisted conversation (deterministic ids),
//                    always rendered first
//   turns          — live exchanges, one Turn per run: a single user-bubble
//                    slot plus the run's assistant entries
//
// The snapshot is a single derived row list plus liveStartIndex, rendered by
// one virtualized container. Because every row comes from one list built
// from one source, a prompt or reply can never render twice, and a turn's
// user bubble always precedes its assistant content. Completion is
// supersession: at the next run_started, settled turns just flip `folded`,
// which moves rows from the live suffix into the identity-cached prefix —
// row keys, row objects and the DOM container are all unchanged, so the
// fold is a pure data transition and nothing remounts.

export type { RetryAttemptRecord, TranscriptRow, TranscriptSnapshot, Turn } from "./types";

export type TranscriptStore = {
  getSnapshot(): TranscriptSnapshot;
  subscribe(listener: () => void): () => void;
  // Stream plumbing.
  applySync(result: ConversationSubscribeResult): void;
  applyEvent(event: ConversationStreamEvent): void;
  // Optimistic local echo for a command this client is submitting. The
  // seeded user_message binds the turn by client_request_id — the bubble
  // keeps its id and never remounts.
  addOptimisticUserEntry(params: {
    clientRequestId: string;
    text: string;
    attachments?: UserChatEntry["attachments"];
    referencedConversations?: UserChatEntry["referencedConversations"];
    // The roles this tab asked to name, until the desktop's user_message says which it named.
    namedRoleIds?: string[];
    // For edit-resend, truncate the visible transcript before inserting the
    // optimistic bubble so it appears at the edited turn immediately. The
    // later stream `rebased` event is an idempotent confirmation.
    baseMessageRef?: HistoryMessageRef;
  }): void;
  removeOptimisticUserEntry(clientRequestId: string): void;
  // edit_resend failure/parked compensation: restore the pre-truncation
  // transcript stashed by addOptimisticUserEntry. Returns false once
  // authoritative data (event/sync/snapshot) invalidated the stash. Optional
  // so lightweight test doubles need not implement it.
  restoreEditResendTranscript?(clientRequestId: string): boolean;
  // Failure surfaced outside the stream (command never bound).
  appendLocalError(message: string): void;
  // History application: "replace" for full (re)loads, "enrich" for the
  // idle quiet refresh (messageRef / full tool payload upgrades).
  applyHistorySnapshot(entries: ChatEntry[], options?: { mode?: HistoryApplyMode }): void;
  // Fold the settled turns outside of run_started (conversation switched
  // away; keeps the next mount clean).
  foldSettledTurns(): void;
  flush(): void;
};

const EMPTY_RETRY_ATTEMPTS: readonly RetryAttemptRecord[] = [];

const EMPTY_SNAPSHOT: TranscriptSnapshot = {
  rows: [],
  liveStartIndex: -1,
  activeTurnKey: null,
  entryCount: 0,
  activeRun: null,
  toolStatus: null,
  toolStatusIsCompaction: false,
  retryAttempts: EMPTY_RETRY_ATTEMPTS,
  manualCompactionResult: null,
  needsHistoryRefresh: false,
  foldRevision: 0,
  revision: 0,
};

// tool_status events without a retryAttempts array leave the current list
// untouched (null result); an array — including an empty one — replaces it.
function normalizeRetryAttempts(raw: unknown): RetryAttemptRecord[] | null {
  if (!Array.isArray(raw)) {
    return null;
  }
  const attempts: RetryAttemptRecord[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") {
      continue;
    }
    const value = entry as Record<string, unknown>;
    const attempt = typeof value.attempt === "number" && Number.isFinite(value.attempt);
    const maxAttempts = typeof value.maxAttempts === "number" && Number.isFinite(value.maxAttempts);
    if (!attempt || !maxAttempts) {
      continue;
    }
    attempts.push({
      attempt: value.attempt as number,
      maxAttempts: value.maxAttempts as number,
      errorMessage: typeof value.errorMessage === "string" ? value.errorMessage : "",
    });
  }
  return attempts;
}

// Streaming-delta commit cadence while the tab is hidden and rAF is frozen.
const HIDDEN_COMMIT_DELAY_MS = 250;

function isDocumentHidden() {
  return typeof document !== "undefined" && document.visibilityState === "hidden";
}

function countLiveSnapshotCharacters(snapshot: TranscriptSnapshot) {
  if (snapshot.liveStartIndex < 0) return 0;
  let count = 0;
  for (let index = snapshot.liveStartIndex; index < snapshot.rows.length; index += 1) {
    const row = snapshot.rows[index];
    if (row?.kind !== "assistant") continue;
    for (const round of row.rounds) {
      for (const block of round.blocks) {
        if (block.kind === "text" || block.kind === "thinking") count += block.text.length;
      }
    }
  }
  return count;
}

function readEventClientRequestId(event: ConversationStreamEvent): string {
  const value = (event as { client_request_id?: unknown }).client_request_id;
  return typeof value === "string" ? value.trim() : "";
}

// Terminals carrying these codes were inferred from missing liveness reports
// (gateway reconcile / desktop ledger sweep) rather than produced by the run
// itself — the run may still be streaming and the settled content incomplete.
function isInferredRunLossErrorCode(errorCode: unknown): boolean {
  return (
    errorCode === "desktop_run_lost" ||
    errorCode === "stale_run" ||
    errorCode === "agent_offline" ||
    errorCode === "desktop_runtime_lease_expired"
  );
}

// Assistant-side content carriers (everything applyDelta folds into a turn's
// entries, except the slot-guarded user_message). Lifecycle events —
// run_started/run_finished/run_queued/rebased/snapshot/tool_status — are not
// content and must always apply.
function isContentDeltaEventType(type: string): boolean {
  switch (type) {
    case "token":
    case "thinking":
    case "tool_call":
    case "tool_call_delta":
    case "tool_result":
    case "tool_output":
    case "hosted_search":
    case "error":
      return true;
    default:
      return false;
  }
}

export function createTranscriptStore(options?: {
  // A stray run_finished arrived for a non-active run while a run is
  // streaming: the local view of the run topology diverged from the gateway
  // log. Fired at most once per applied sync so the app layer can trigger a
  // resubscribe (which re-arms the signal).
  onDivergence?: () => void;
  // Text shown for a failed run: lets the app localize known error codes.
  describeRunFailure?: (errorCode: string | undefined, message: string) => string;
}): TranscriptStore {
  let historyEntries: ChatEntry[] = [];
  let turns: Turn[] = [];
  // edit_resend optimistic-truncation stash: the pre-truncation transcript
  // captured at submit time so a failed/parked command can restore it locally
  // — the offline case where the compensating history refresh cannot run.
  // Any authoritative apply (stream event, sync, history snapshot) clears it:
  // restoring stale arrays over newer data would corrupt the transcript.
  let editResendStash: {
    clientRequestId: string;
    historyEntries: ChatEntry[];
    turns: Turn[];
  } | null = null;
  let activeRun: StreamRunActivity | null = null;
  let toolStatus: string | null = null;
  let toolStatusIsCompaction = false;
  let retryAttempts: readonly RetryAttemptRecord[] = EMPTY_RETRY_ATTEMPTS;
  let manualCompactionResult: ManualCompactionResult | null = null;
  let foldRevision = 0;
  let localTurnSeq = 0;
  // Idempotency cursor: the highest log seq already applied. Re-subscribe
  // replays and snapshot+replay overlaps are dropped below it.
  let lastSeq = 0;
  // Debounces onDivergence: one signal per applied sync (reset in applySync),
  // and never twice from the same stream position across syncs.
  let divergenceSignaled = false;
  let lastDivergenceSeq = -1;
  // A rebased event whose truncation anchor was not found locally: the server
  // authoritatively deleted a settled suffix this transcript still renders
  // (the pre-message_ref pile-up bug, lost events, retention gaps). The next
  // history snapshot applies as an authoritative replace (alignHistory
  // rebaseReconcile) instead of a lag-protective enrich.
  let rebaseDivergent = false;
  // One resync nudge per unique missing anchor, ever — a replayed miss must
  // not ping-pong resubscribes (each resync replays the same failing event).
  const signaledRebaseAnchorMisses = new Set<string>();

  let snapshot = EMPTY_SNAPSHOT;
  let dirty = false;
  let rafId: number | null = null;
  let hiddenCommitTimer: ReturnType<typeof setTimeout> | null = null;
  let visibleCommitTimer: ReturnType<typeof setTimeout> | null = null;
  let renderedCharacterCount = 0;
  const listeners = new Set<() => void>();

  // Row caches: history rows rebuild only when the history region changes;
  // turn rows rebuild only for the turn object that changed (turns are
  // immutable-updated, so a token delta re-derives one turn's rows per
  // commit, not the whole transcript). The assembled folded-region array is
  // additionally cached by identity so the virtualized region's props stay
  // referentially stable across streaming commits.
  let historyRowsCache: { entries: ChatEntry[]; rows: TranscriptRow[] } | null = null;
  const turnRowsCache = new WeakMap<Turn, TranscriptRow[]>();
  let foldedRowsCache: {
    historyEntries: ChatEntry[];
    foldedTurns: Turn[];
    rows: TranscriptRow[];
    keys: ReadonlySet<string>;
  } | null = null;

  const historyRows = (): TranscriptRow[] => {
    if (historyRowsCache?.entries !== historyEntries) {
      historyRowsCache = {
        entries: historyEntries,
        rows: normalizeSettledRowRounds(buildRowsFromEntries(historyEntries, "history")),
      };
    }
    return historyRowsCache.rows;
  };

  const rowsForTurn = (turn: Turn): TranscriptRow[] => {
    let rows = turnRowsCache.get(turn);
    if (!rows) {
      rows = buildTurnRows(turn);
      turnRowsCache.set(turn, rows);
    }
    return rows;
  };

  const findTurnByCri = (clientRequestId: string): Turn | null => {
    if (!clientRequestId) return null;
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index];
      if (turn && turn.clientRequestId === clientRequestId) {
        return turn;
      }
    }
    return null;
  };

  const findTurnByRunId = (runId: string): Turn | null => {
    if (!runId) return null;
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index];
      if (turn && turn.runId === runId) {
        return turn;
      }
    }
    return null;
  };

  const findStreamingTurn = (): Turn | null => {
    for (let index = turns.length - 1; index >= 0; index -= 1) {
      const turn = turns[index];
      if (turn && turn.phase === "streaming") {
        return turn;
      }
    }
    return null;
  };

  // replaceTurn runs for every streamed event. It writes into a private copy
  // of `turns` instead of mapping the whole list each time: the first replace
  // after `turns` was reassigned copies it once, later ones are O(1) for the
  // usual target (the newest turn; the lookup scans from the end). Every
  // other assignment yields a new array, so it is never this private copy.
  let ownedTurns: Turn[] | null = null;
  const replaceTurn = (previous: Turn, next: Turn) => {
    if (previous === next) return;
    const index = turns.lastIndexOf(previous);
    if (index < 0) return;
    if (turns !== ownedTurns) {
      turns = turns.slice();
      ownedTurns = turns;
    }
    turns[index] = next;
  };

  // Binds a turn to its run. If a separate turn already exists for that run
  // (a seeded `run:` turn created before the ownership was known), the two
  // describe the same exchange: absorb its content into `turn` — the user
  // bubble's identity always wins — and drop the duplicate.
  const adoptRun = (turn: Turn, runId: string): Turn => {
    if (!runId || turn.runId === runId) {
      return turn;
    }
    const existing = findTurnByRunId(runId);
    let next: Turn = { ...turn, runId };
    if (existing && existing !== turn) {
      const ownIds = new Set(next.entries.map((entry) => entry.id));
      const absorbed = existing.entries.filter((entry) => !ownIds.has(entry.id));
      next = {
        ...next,
        user: next.user ?? existing.user,
        entries: absorbed.length ? [...next.entries, ...absorbed] : next.entries,
        phase: existing.phase === "streaming" ? "streaming" : next.phase,
      };
      turns = turns.filter((candidate) => candidate !== existing);
    }
    return next;
  };

  const buildSnapshot = (): TranscriptSnapshot => {
    const activeTurn = findStreamingTurn();
    // Partition, not prefix: a folded turn can sit after a still-pending one
    // in creation order (a foreign run completing while this client's prompt
    // waits), and its rows must still land in the virtualized region.
    const foldedTurns: Turn[] = [];
    const unfoldedTurns: Turn[] = [];
    let entryCount = historyEntries.length;
    for (const turn of turns) {
      (turn.folded ? foldedTurns : unfoldedTurns).push(turn);
      entryCount += turn.entries.length + (turn.user ? 1 : 0);
    }

    const cacheValid =
      foldedRowsCache !== null &&
      foldedRowsCache.historyEntries === historyEntries &&
      foldedRowsCache.foldedTurns.length === foldedTurns.length &&
      foldedRowsCache.foldedTurns.every((turn, index) => turn === foldedTurns[index]);
    let foldedRows: TranscriptRow[];
    if (cacheValid && foldedRowsCache) {
      foldedRows = foldedRowsCache.rows;
    } else {
      foldedRows = dedupeRowKeys([
        ...historyRows(),
        ...foldedTurns.flatMap((turn) => rowsForTurn(turn)),
      ]);
      foldedRowsCache = {
        historyEntries,
        foldedTurns,
        rows: foldedRows,
        keys: new Set(foldedRows.map((row) => row.key)),
      };
    }

    const foldedKeys = foldedRowsCache?.keys ?? new Set<string>();
    const liveKeys = new Set<string>();
    const seenKeys = {
      has: (key: string) => foldedKeys.has(key) || liveKeys.has(key),
      add: (key: string) => liveKeys.add(key),
    };
    const liveRows = dedupeRowKeys(
      unfoldedTurns.flatMap((turn) => rowsForTurn(turn)),
      seenKeys,
    );

    return {
      // When nothing is live the snapshot exposes the cached prefix array
      // itself, so idle commits keep full row-list identity.
      rows: liveRows.length > 0 ? [...foldedRows, ...liveRows] : foldedRows,
      liveStartIndex: liveRows.length > 0 ? foldedRows.length : -1,
      activeTurnKey: activeTurn?.key ?? null,
      entryCount,
      activeRun,
      toolStatus,
      toolStatusIsCompaction,
      retryAttempts,
      manualCompactionResult,
      needsHistoryRefresh: rebaseDivergent || turns.some((turn) => turn.contentStale === true),
      foldRevision,
      revision: snapshot.revision + 1,
    };
  };

  const emit = () => {
    for (const listener of listeners) {
      listener();
    }
  };
  const commit = () => {
    rafId = null;
    if (hiddenCommitTimer !== null) {
      clearTimeout(hiddenCommitTimer);
      hiddenCommitTimer = null;
    }
    if (visibleCommitTimer !== null) {
      clearTimeout(visibleCommitTimer);
      visibleCommitTimer = null;
    }
    if (!dirty) {
      return;
    }
    dirty = false;
    snapshot = buildSnapshot();
    renderedCharacterCount = countLiveSnapshotCharacters(snapshot);
    emit();
  };
  // While a batch is open (applySync), schedule() only marks dirty: the
  // snapshot rebuild and the event replay must land as ONE commit, never an
  // intermediate frame at the (older) snapshot state.
  let batchDepth = 0;
  const schedule = (flush?: boolean, adaptive = false) => {
    dirty = true;
    if (batchDepth > 0) {
      return;
    }
    if (flush) {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      commit();
      return;
    }
    if (isDocumentHidden()) {
      // rAF never fires in a hidden tab, so streamed deltas would pile up
      // unrendered until refocus. A single coarse timer keeps commits
      // flowing (browser throttling may stretch it — that only delays a
      // snapshot nobody is looking at); the flush-on-visible listener
      // paints the final state the instant the tab comes back.
      if (rafId !== null && typeof cancelAnimationFrame === "function") {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      if (visibleCommitTimer !== null) {
        clearTimeout(visibleCommitTimer);
        visibleCommitTimer = null;
      }
      if (hiddenCommitTimer === null) {
        hiddenCommitTimer = setTimeout(commit, HIDDEN_COMMIT_DELAY_MS);
      }
      return;
    }
    if (hiddenCommitTimer !== null) {
      clearTimeout(hiddenCommitTimer);
      hiddenCommitTimer = null;
    }
    const renderDelay = adaptive ? resolveStreamingRenderDelay(renderedCharacterCount) : 0;
    if (renderDelay > 0 && typeof setTimeout === "function") {
      if (visibleCommitTimer === null && rafId === null) {
        visibleCommitTimer = setTimeout(() => {
          visibleCommitTimer = null;
          if (!dirty) return;
          if (typeof requestAnimationFrame === "function") {
            rafId = requestAnimationFrame(commit);
          } else {
            commit();
          }
        }, renderDelay);
      }
      return;
    }
    if (rafId === null && typeof requestAnimationFrame === "function") {
      rafId = requestAnimationFrame(commit);
    } else if (typeof requestAnimationFrame !== "function") {
      commit();
    }
  };

  // Folding flips flags only: every settled turn moves into the virtualized
  // region with identical rows. `settleStreaming` additionally retires a
  // still-streaming turn whose run is being superseded by a new run_started.
  const foldSettled = (settleStreaming: boolean): boolean => {
    let changed = false;
    const next = turns.map((turn) => {
      if (turn.phase === "settled" && !turn.folded) {
        changed = true;
        return { ...turn, folded: true };
      }
      if (settleStreaming && turn.phase === "streaming") {
        changed = true;
        return { ...turn, phase: "settled" as const, folded: true };
      }
      return turn;
    });
    if (changed) {
      turns = next;
      foldRevision += 1;
    }
    return changed;
  };

  const setToolStatus = (status: string | null, isCompaction: boolean, flush?: boolean) => {
    const next = status?.trim() ? status.trim() : null;
    const nextCompaction = Boolean(next) && isCompaction;
    if (toolStatus === next && toolStatusIsCompaction === nextCompaction) {
      return;
    }
    toolStatus = next;
    toolStatusIsCompaction = nextCompaction;
    schedule(flush);
  };

  const setRetryAttempts = (next: readonly RetryAttemptRecord[], flush?: boolean) => {
    if (retryAttempts.length === 0 && next.length === 0) {
      return;
    }
    retryAttempts = next.length === 0 ? EMPTY_RETRY_ATTEMPTS : next;
    schedule(flush);
  };

  const applyUserMessage = (event: ConversationStreamEvent, runId: string) => {
    const payload = event as {
      message?: unknown;
      message_id?: unknown;
      messageId?: unknown;
      uploaded_files?: unknown;
      referenced_conversations?: unknown;
      referencedConversations?: unknown;
      message_ref?: unknown;
    };
    const clientRequestId = readEventClientRequestId(event);
    const text = typeof payload.message === "string" ? payload.message : "";
    const messageIdRaw = payload.message_id ?? payload.messageId;
    const messageId = typeof messageIdRaw === "string" ? messageIdRaw.trim() : "";
    const attachments = normalizeLiveUploadedFiles(payload.uploaded_files);
    const referencedConversations = normalizeLiveConversationReferences(
      payload.referenced_conversations ?? payload.referencedConversations,
      event.conversation_id ?? "",
    );
    const roles = readUserMessageRoles(event);
    if (!text.trim() && attachments.length === 0) {
      return;
    }
    // The message's persisted identity (desktop stamps it at persist time):
    // the bare id aligns live turns with their history twins, the full ref
    // additionally lets a follow-up edit-resend anchor its rebase on this
    // turn without waiting for the post-run history refresh.
    const messageRef = readHistoryMessageRef(payload.message_ref);
    const bindUserIdentity = (user: UserChatEntry): UserChatEntry => {
      let next = user;
      if (messageId && next.messageId !== messageId) {
        next = { ...next, messageId };
      }
      if (messageRef && next.messageRef?.messageId !== messageRef.messageId) {
        next = { ...next, messageRef };
      }
      if ((next.referencedConversations?.length ?? 0) === 0 && referencedConversations.length > 0) {
        next = { ...next, referencedConversations };
      }
      return withUserMessageRoles(next, roles);
    };
    if (messageRef) {
      // Fresh-open overlap: the fetched history may already render this very
      // message's persisted echo while its run replays into a live turn. The
      // exchange now belongs to the turn — truncate the region at the echo so
      // the prompt renders once. Log eviction is prefix-based, so a replay
      // containing this user_message also contains the rest of its run.
      const echoIndex = historyEntries.findIndex(
        (entry) => entry.kind === "user" && entry.messageRef?.messageId === messageRef.messageId,
      );
      if (echoIndex >= 0) {
        historyEntries = historyEntries.slice(0, echoIndex);
        schedule(true);
      }
    }

    // (1) Our own submission: bind the optimistic turn to its run. The user
    // slot is already filled — the bubble keeps its id, nothing remounts.
    const ownTurn = findTurnByCri(clientRequestId);
    if (ownTurn) {
      let next = adoptRun(ownTurn, runId);
      if (!next.user) {
        next = {
          ...next,
          user: {
            id: optimisticUserEntryId(clientRequestId),
            kind: "user",
            text,
            attachments,
            referencedConversations,
            ...withUserMessageRoles({}, roles),
            messageId: messageId || undefined,
            messageRef,
            timestamp: Date.now(),
          },
        };
      } else {
        const boundUser = bindUserIdentity(next.user);
        if (boundUser !== next.user) {
          next = { ...next, user: boundUser };
        }
      }
      if (next !== ownTurn) {
        replaceTurn(ownTurn, next);
        schedule(true);
      }
      return;
    }

    // (2) The run already has a turn: fill the single user slot iff empty.
    const runTurn = findTurnByRunId(runId);
    if (runTurn) {
      if (!runTurn.user) {
        replaceTurn(runTurn, {
          ...runTurn,
          user: {
            id: seededUserEntryId(runId),
            kind: "user",
            text,
            attachments,
            referencedConversations,
            ...withUserMessageRoles({}, roles),
            messageId: messageId || undefined,
            messageRef,
            timestamp: Date.now(),
          },
        });
        schedule(true);
      } else {
        const boundUser = bindUserIdentity(runTurn.user);
        if (boundUser !== runTurn.user) {
          replaceTurn(runTurn, { ...runTurn, user: boundUser });
          schedule(true);
        }
      }
      return;
    }

    // (3) Foreign/seeded turn (another viewer's command, replay).
    const seq = readEventSeq(event);
    turns = [
      ...turns,
      {
        ...createTurn({
          key: runId ? `run:${runId}` : `run:seed-${seq}`,
          runId,
          clientRequestId,
          phase: activeRun?.runId === runId && runId !== "" ? "streaming" : "pending",
        }),
        user: {
          id: runId ? seededUserEntryId(runId) : `r:seed-${seq}:u`,
          kind: "user",
          text,
          attachments,
          referencedConversations,
          ...withUserMessageRoles({}, roles),
          messageId: messageId || undefined,
          messageRef,
          timestamp: Date.now(),
        },
      },
    ];
    schedule(true);
  };

  const applyDelta = (event: ConversationStreamEvent, runId: string) => {
    if (event.type === "user_message") {
      applyUserMessage(event, runId);
      return;
    }
    let turn = findTurnByRunId(runId) ?? (runId === "" ? findStreamingTurn() : null);
    if (!turn && runId === "") {
      // Reuse the trailing orphan turn so run-less deltas coalesce into one
      // exchange instead of fragmenting into a turn per event.
      const last = turns[turns.length - 1];
      if (last?.key.startsWith("run:orphan") && !last.folded) {
        turn = last;
      }
    }
    if (!turn) {
      // Content for a run the store never saw start (defensive).
      const seq = readEventSeq(event);
      turn = createTurn({
        key: runId ? `run:${runId}` : `run:orphan-${seq}`,
        runId,
        phase: activeRun?.runId === runId && runId !== "" ? "streaming" : "settled",
      });
      turns = [...turns, turn];
    }
    const next = applyEventToTurn(turn, event as ChatEvent);
    if (next !== turn) {
      replaceTurn(turn, next);
      schedule(false, true);
    }
  };

  const rebuildActiveTurnFromSnapshot = (entriesJson: string, runId: string) => {
    const parsed = parseSnapshotEntries(entriesJson);
    let turn =
      findTurnByRunId(runId) ??
      (activeRun?.clientRequestId ? findTurnByCri(activeRun.clientRequestId) : null);
    if (!turn) {
      if (parsed.length === 0) {
        return;
      }
      turn = createTurn({ key: `run:${runId}`, runId, phase: "streaming" });
      turns = [...turns, turn];
    }
    let next = adoptRun(turn, runId);
    next = rebuildTurnFromSnapshot(next, parsed);
    if (next.inferredLossErrorEntryId) {
      next = { ...next, inferredLossErrorEntryId: undefined };
    }
    if (next.phase !== "streaming" || next.folded) {
      next = { ...next, phase: "streaming", folded: false };
    }
    replaceTurn(turn, next);
    schedule(true);
  };

  // A turn the desktop ran and failed ends as a completed run: the failure is
  // on the meta of the projection's last round, and no error event or failed
  // run_finished follows. Record it from the projection so a WebUI diagnostics
  // export contains it; each run is recorded once. Only the first assistant
  // entry of a round carries its meta, so entries without one are skipped.
  const recordProjectedFailure = (entries: ChatEntry[], runId: string, at?: number) => {
    for (let index = entries.length - 1; index >= 0; index -= 1) {
      const entry = entries[index];
      if (entry?.kind !== "assistant" || !entry.meta) continue;
      const meta = entry.meta;
      const error = meta.stopReason === "error" ? meta.errorMessage?.trim() : "";
      if (!error) return;
      recordTurnFailure(
        {
          surface: "webui",
          error,
          errorDetail: readTurnErrorDetail(meta.errorDetail) ?? null,
          ...(meta.provider ? { providerId: meta.provider } : {}),
          ...(meta.model ? { model: meta.model } : {}),
          runId,
        },
        at,
      );
      return;
    }
  };

  const applyRunContentSnapshot = (event: ConversationStreamEvent) => {
    const runId = readEventRunId(event);
    if (!runId) {
      return;
    }
    const payload = event as {
      revision?: unknown;
      entries_json?: unknown;
      content_complete?: unknown;
      history_required?: unknown;
    };
    const revision =
      typeof payload.revision === "number" && Number.isFinite(payload.revision)
        ? Math.max(0, Math.floor(payload.revision))
        : 0;
    let turn = findTurnByRunId(runId);
    if (turn?.terminalContentRevision !== undefined && revision <= turn.terminalContentRevision) {
      return;
    }
    const parsed = parseAuthoritativeSnapshotEntries(payload.entries_json);
    const historyRequired = payload.history_required === true;
    const contentComplete =
      payload.content_complete !== false && !historyRequired && parsed !== null;
    if (parsed === null) {
      if (turn && turn.contentStale !== true) {
        replaceTurn(turn, { ...turn, contentStale: true, contentConfirmed: false });
        schedule(true);
      }
      return;
    }
    if (!turn) {
      turn = createTurn({
        key: `run:${runId}`,
        runId,
        phase: activeRun?.runId === runId ? "streaming" : "settled",
      });
      turns = [...turns, turn];
    }
    const inferredErrorEntryId = turn.inferredLossErrorEntryId;
    const realErrorEntries = turn.entries.filter(
      (entry): entry is Extract<ChatEntry, { kind: "assistant" | "error" }> =>
        (entry.kind === "error" || (entry.kind === "assistant" && entry.id.includes(":err:"))) &&
        entry.id !== inferredErrorEntryId,
    );
    let next =
      historyRequired && parsed.length === 0
        ? adoptRun(turn, runId)
        : rebuildTurnFromSnapshot(adoptRun(turn, runId), parsed);
    if (realErrorEntries.length > 0) {
      const errorTexts = new Set(next.entries.map(entryErrorText));
      const missingErrors = realErrorEntries.filter(
        (entry) => !errorTexts.has(entryErrorText(entry)),
      );
      if (missingErrors.length > 0) {
        next = { ...next, entries: [...next.entries, ...missingErrors] };
      }
    }
    next = {
      ...next,
      phase: turn.phase,
      folded: turn.folded,
      terminalContentRevision: revision,
      contentConfirmed: contentComplete,
      contentStale: !contentComplete,
      inferredLossErrorEntryId: undefined,
    };
    replaceTurn(turn, next);
    schedule(true);
    recordProjectedFailure(parsed, runId, readEventTime(event));
  };

  const applyRunFinished = (event: ConversationStreamEvent) => {
    const runId = readEventRunId(event);
    const finishesDifferentActiveRun = Boolean(
      activeRun && runId !== "" && runId !== activeRun.runId,
    );
    if (finishesDifferentActiveRun) {
      // Stray terminal for a non-active run (the gateway appends these
      // deliberately, e.g. failing a superseded queued run). A reliable
      // terminal for an older run is still allowed to settle/correct that
      // run, but it must never touch the currently active run.
      const stray = findTurnByRunId(runId);
      const reason = (event as { reason?: unknown }).reason;
      if (reason === "superseded" && stray && !stray.folded) {
        turns = turns.filter((turn) => turn !== stray);
        schedule(true);
        if (!divergenceSignaled && lastSeq !== lastDivergenceSeq) {
          divergenceSignaled = true;
          lastDivergenceSeq = lastSeq;
          options?.onDivergence?.();
        }
        return;
      }
      // The active run may itself be a zombie (its own run_finished was
      // lost); let the app resync this conversation to converge. The seq
      // guard stops a resync loop when a reset replay re-delivers the same
      // stray on every subscribe.
      if (!stray) {
        if (!divergenceSignaled && lastSeq !== lastDivergenceSeq) {
          divergenceSignaled = true;
          lastDivergenceSeq = lastSeq;
          options?.onDivergence?.();
        }
        return;
      }
    }
    const payload = event as {
      status?: string;
      message?: string;
      reason?: string;
      error_code?: string;
      // The backend's classification of the failure: `error_detail` from a
      // Gateway-run K-brain, `errorDetail` from a desktop error event.
      error_detail?: unknown;
      errorDetail?: unknown;
    };
    const inferredLoss =
      payload.status === "failed" && isInferredRunLossErrorCode(payload.error_code);
    let turn = findTurnByRunId(runId) ?? findStreamingTurn();
    if (turn && !inferredLoss && turn.inferredLossErrorEntryId) {
      const previousTurn = turn;
      const correctedTurn = {
        ...previousTurn,
        entries: previousTurn.entries.filter(
          (entry) => entry.id !== previousTurn.inferredLossErrorEntryId,
        ),
        inferredLossErrorEntryId: undefined,
      };
      replaceTurn(previousTurn, correctedTurn);
      turn = correctedTurn;
    }
    if (payload.status === "failed" && payload.message && payload.reason !== "superseded") {
      if (!turn) {
        turn = createTurn({ key: `run:${runId || `finished-${readEventSeq(event)}`}`, runId });
        turns = [...turns, turn];
      }
      const previousEntryIds = new Set(turn.entries.map((entry) => entry.id));
      let withError = applyEventToTurn(turn, {
        type: "error",
        message:
          options?.describeRunFailure?.(payload.error_code, payload.message) ?? payload.message,
        rawMessage: payload.message,
        errorDetail: payload.error_detail ?? payload.errorDetail,
        at: readEventTime(event),
      } as ChatEvent);
      if (inferredLoss) {
        const inferredErrorEntry = withError.entries.find(
          (entry) => !previousEntryIds.has(entry.id),
        );
        if (inferredErrorEntry) {
          withError = {
            ...withError,
            inferredLossErrorEntryId: inferredErrorEntry.id,
          };
        }
      }
      replaceTurn(turn, withError);
      turn = withError;
    }
    // A failure inferred from missing liveness reports (desktop_run_lost &
    // co) may have cut the stream mid-reply, so the streamed copy cannot be
    // trusted as the full content: mark it stale so the post-persist history
    // refresh may adopt the real reply (enrichTurnFromHistory). A gateway
    // resurrection rebuilds from the runtime snapshot and clears the mark.
    const shouldMarkContentStale = inferredLoss || turn?.contentConfirmed !== true;
    if (turn && (turn.phase !== "settled" || turn.contentStale !== shouldMarkContentStale)) {
      replaceTurn(turn, {
        ...turn,
        phase: "settled",
        contentStale: shouldMarkContentStale,
      });
    }
    if (!finishesDifferentActiveRun) {
      activeRun = null;
      setToolStatus(null, false);
      setRetryAttempts(EMPTY_RETRY_ATTEMPTS);
    }
    schedule(true);
  };

  // edit_resend: truncate the transcript at the edited user message. This is
  // shared by the synchronous optimistic path and the authoritative stream
  // event so the latter remains idempotent when it arrives.
  const readRebaseAnchor = (ref: unknown): { messageId: string; contentHash: string } | null => {
    if (!ref || typeof ref !== "object") {
      return null;
    }
    const refValue = ref as Record<string, unknown>;
    const rawMessageId = refValue.message_id ?? refValue.messageId;
    const messageId = typeof rawMessageId === "string" ? rawMessageId.trim() : "";
    const rawContentHash = refValue.content_hash ?? refValue.contentHash;
    const contentHash = typeof rawContentHash === "string" ? rawContentHash.trim() : "";
    if (!messageId && !contentHash) {
      return null;
    }
    return { messageId, contentHash };
  };

  const rebaseFromMessageRef = (ref: unknown): boolean => {
    const anchor = readRebaseAnchor(ref);
    if (!anchor) {
      return false;
    }
    const { messageId, contentHash } = anchor;
    // Prefer the exact message id; the content hash is only a fallback for
    // refs without one — matching on it eagerly would truncate at the FIRST
    // occurrence of a re-sent identical prompt.
    const matchesRef = (user: UserChatEntry | null) => {
      if (!user?.messageRef) {
        return false;
      }
      if (messageId !== "") {
        return user.messageRef.messageId === messageId;
      }
      return contentHash !== "" && user.messageRef.contentHash === contentHash;
    };

    const turnIndex = turns.findIndex((turn) => matchesRef(turn.user));
    if (turnIndex >= 0) {
      turns = [
        ...turns.slice(0, turnIndex),
        ...turns.slice(turnIndex).filter((turn) => turn.phase === "pending"),
      ];
      return true;
    }

    const entryIndex = historyEntries.findIndex(
      (entry) => entry.kind === "user" && matchesRef(entry),
    );
    if (entryIndex < 0) {
      return false;
    }
    historyEntries = historyEntries.slice(0, entryIndex);
    turns = turns.filter((turn) => turn.phase === "pending");
    return true;
  };

  const applyRebased = (event: ConversationStreamEvent) => {
    const ref = (event as { base_message_ref?: unknown }).base_message_ref;
    if (rebaseFromMessageRef(ref)) {
      schedule(true);
      return;
    }
    const anchor = readRebaseAnchor(ref);
    if (!anchor) {
      return;
    }
    // The truncation anchor is nowhere in this transcript (its turn was
    // created before the persisted identity was known, or the anchor events
    // fell out of the buffer). Silently keeping the tail is exactly how old
    // edit versions pile up as extra user bubbles: mark the transcript
    // rebase-divergent so the next history snapshot applies as an
    // authoritative replace, and nudge one resync per unique anchor in case
    // the anchor-bearing events were merely lost from this subscription.
    rebaseDivergent = true;
    schedule(true);
    const anchorKey = anchor.messageId || anchor.contentHash;
    if (!divergenceSignaled && !signaledRebaseAnchorMisses.has(anchorKey)) {
      divergenceSignaled = true;
      signaledRebaseAnchorMisses.add(anchorKey);
      options?.onDivergence?.();
    }
  };

  function applyOne(event: ConversationStreamEvent) {
    editResendStash = null;
    // 轨迹不在 run snapshot 里，必须先于 transcript cursor 分流。其自身按完整事件
    // 身份去重，因此重连重放不会重复，也不会被 snapshot.asOfSeq 错误吞掉。
    if (absorbTrajectoryChatEvent(event)) return;
    const seq = readEventSeq(event);
    if (seq > 0) {
      if (seq <= lastSeq) {
        // Already applied (resubscribe replay / snapshot overlap).
        return;
      }
      lastSeq = seq;
    }
    if (event.type === "token" && event.usageLive === true) {
      noteLiveUsageReport(event.conversation_id);
    }
    const runId = readEventRunId(event);
    switch (event.type) {
      case "run_started": {
        // Fold the previous exchange into the virtualized region in the same
        // commit that renders the new run — the one intentional layout change.
        foldSettled(true);
        const clientRequestId = readEventClientRequestId(event);
        let turn = findTurnByCri(clientRequestId) ?? findTurnByRunId(runId);
        if (!turn) {
          turn = createTurn({ key: `run:${runId}`, runId, clientRequestId });
          turns = [...turns, turn];
        }
        const bound = adoptRun(turn, runId);
        const entries = bound.inferredLossErrorEntryId
          ? bound.entries.filter((entry) => entry.id !== bound.inferredLossErrorEntryId)
          : bound.entries;
        replaceTurn(turn, {
          ...bound,
          entries,
          phase: "streaming",
          folded: false,
          inferredLossErrorEntryId: undefined,
        });
        activeRun = {
          runId,
          state: "running",
          startedSeq: seq,
          toolStatus: null,
          toolStatusIsCompaction: false,
          clientRequestId: clientRequestId || undefined,
          updatedAt: Date.now(),
        };
        setToolStatus(null, false, true);
        setRetryAttempts(EMPTY_RETRY_ATTEMPTS, true);
        schedule(true);
        return;
      }
      case "run_finished": {
        applyRunFinished(event);
        return;
      }
      case "run_content_snapshot": {
        applyRunContentSnapshot(event);
        return;
      }
      case "run_queued": {
        // The prompt went into the desktop queue: drop its turn (user bubble
        // and provisional entries); the queue panel shows it instead.
        const turn = findTurnByRunId(runId) ?? findTurnByCri(readEventClientRequestId(event));
        if (turn && !turn.folded) {
          turns = turns.filter((candidate) => candidate !== turn);
          schedule(true);
        }
        if (activeRun?.runId === runId) {
          activeRun = null;
          schedule(true);
        }
        return;
      }
      case "rebased": {
        resetLiveTrajectoryForRebase(event.conversation_id ?? "");
        applyRebased(event);
        return;
      }
      case "snapshot": {
        const payload = event as { entries_json?: string; as_of_seq?: number };
        const asOfSeq =
          typeof payload.as_of_seq === "number" && Number.isFinite(payload.as_of_seq)
            ? Math.floor(payload.as_of_seq)
            : 0;
        if (asOfSeq > 0 && asOfSeq <= lastSeq) {
          // Snapshot events carry no seq of their own; a replayed one that
          // covers less of the log than we already applied must not roll the
          // active turn back to an older state.
          return;
        }
        rebuildActiveTurnFromSnapshot(payload.entries_json ?? "", runId);
        if (asOfSeq > 0) {
          // The snapshot content covers the log through as_of_seq; drop the
          // overlapping tail of any concurrent replay.
          lastSeq = Math.max(lastSeq, asOfSeq);
        }
        const status = (event as { tool_status?: string | null }).tool_status ?? null;
        setToolStatus(
          typeof status === "string" ? status : null,
          (event as { tool_status_is_compaction?: boolean }).tool_status_is_compaction === true,
          true,
        );
        return;
      }
      case "tool_status": {
        const status = (event as { status?: string | null }).status ?? null;
        setToolStatus(
          typeof status === "string" ? status : null,
          (event as { isCompaction?: boolean }).isCompaction === true,
        );
        const nextRetryAttempts = normalizeRetryAttempts(
          (event as { retryAttempts?: unknown }).retryAttempts,
        );
        if (nextRetryAttempts !== null) {
          setRetryAttempts(nextRetryAttempts);
        }
        if (activeRun && activeRun.runId === runId) {
          activeRun = { ...activeRun, toolStatus, toolStatusIsCompaction };
        }
        return;
      }
      case "manual_compaction_result": {
        // 本分支是 switch 里唯一直读载荷形状的地方，必须与相邻 case 一样防御式
        // 解构：可靠 ingress journal 会重放本帧，缺字段的畸形帧若抛 TypeError 会
        // 在每次重订阅时复现并打断整条应用链。operationId 非字符串/空、status 不在
        // 白名单内、message 非字符串——一律降级（丢帧或空串），永不抛错。
        const rawOperationId = (event as { operationId?: unknown }).operationId;
        const operationId = typeof rawOperationId === "string" ? rawOperationId.trim() : "";
        if (!operationId) return;
        const rawStatus = (event as { status?: unknown }).status;
        if (
          rawStatus !== "compacted" &&
          rawStatus !== "failed" &&
          rawStatus !== "busy" &&
          rawStatus !== "skipped"
        ) {
          return;
        }
        const rawMessage = (event as { message?: unknown }).message;
        manualCompactionResult = {
          operationId,
          status: rawStatus,
          message: typeof rawMessage === "string" ? rawMessage.trim() : "",
        };
        schedule(true);
        return;
      }
      default: {
        applyDelta(event, runId);
      }
    }
  }

  const applySyncLocked = (result: ConversationSubscribeResult) => {
    // A completed (re)subscribe is the convergence point: re-arm the
    // divergence signal so a later stray burst can trigger another resync.
    divergenceSignaled = false;
    // Runs whose settled turn kept its streamed entries across a reset (the
    // replay cannot rebuild them from the start): their replayed content
    // deltas must not re-apply on top of the kept entries.
    const suppressedReplayDeltaRuns = new Set<string>();
    if (result.reset) {
      // Seq continuity broke (gateway restart / buffer gap). Folded and
      // settled turns hold finished content with stable ids — fold, never
      // drop. A streaming turn's content is rebuilt from the snapshot and
      // replay, but the turn object (and its user bubble) survives, so the
      // active exchange never remounts. Pending turns — optimistic echoes
      // whose run hasn't started — survive untouched and bind normally
      // when their seed replays.
      lastSeq = 0;
      let changed = false;
      turns = turns.map((turn) => {
        if (turn.phase === "settled" && !turn.folded) {
          changed = true;
          return { ...turn, folded: true };
        }
        if (turn.phase === "streaming") {
          changed = true;
          const replayRebuildsRun =
            turn.runId !== "" &&
            result.events.some(
              (event) => event.type === "run_started" && readEventRunId(event) === turn.runId,
            );
          if (result.activity && result.activity.runId === turn.runId) {
            // Still running server-side: the snapshot/replay rebuilds the
            // content into this same turn object. When the incoming snapshot
            // targets this run, keep the delta-built entries so the rebuild
            // can compare per-tool-call progress instead of starting blind.
            // Without a snapshot or a from-the-start replay the rebuild is
            // partial: mark it stale so the post-run enrich adopts the
            // persisted reply wholesale.
            if (result.snapshot?.runId === turn.runId) {
              return turn;
            }
            return { ...turn, entries: [], contentStale: !replayRebuildsRun };
          }
          // The run ended while this client was away: settle the turn (never
          // strand it as a pending zombie).
          if (result.activity) {
            // Superseded by the now-active run: rebuild this turn's content
            // from history via the idle enrich after the active run settles
            // (that busy window outlasts the desktop's post-run flush).
            return { ...turn, entries: [], phase: "settled" as const };
          }
          // Nothing is running server-side, so the enrich fires immediately
          // and can race the desktop's post-run flush. Clear the content only
          // when the replay rebuilds it from the run's start — otherwise the
          // kept streamed entries are the reply's only copy. They may still
          // be incomplete, so they are marked stale: the enrich adopts the
          // persisted reply wholesale once the flush lands.
          if (replayRebuildsRun || turn.entries.length === 0) {
            return { ...turn, entries: [], phase: "settled" as const };
          }
          if (turn.runId !== "") {
            suppressedReplayDeltaRuns.add(turn.runId);
          }
          return { ...turn, phase: "settled" as const, contentStale: true };
        }
        return turn;
      });
      if (changed) {
        foldRevision += 1;
      }
      toolStatus = null;
      toolStatusIsCompaction = false;
      retryAttempts = EMPTY_RETRY_ATTEMPTS;
      // Set the activity before the rebuild so the snapshot can target the
      // optimistic pending turn by client_request_id (its user bubble then
      // keeps its identity instead of a duplicate run turn appearing).
      activeRun = result.activity;
      if (result.snapshot) {
        rebuildActiveTurnFromSnapshot(result.snapshot.entriesJson, result.snapshot.runId);
        lastSeq = Math.max(lastSeq, result.snapshot.asOfSeq);
      }
    } else {
      activeRun = result.activity;
      if (result.snapshot) {
        // Late join mid-run where the buffer cannot cover the run start.
        // The snapshot folds every event through asOfSeq into its entries;
        // advancing the cursor drops the overlapping replay below.
        const existing = findTurnByRunId(result.snapshot.runId);
        if (!existing || existing.entries.length === 0 || result.snapshot.asOfSeq > lastSeq) {
          rebuildActiveTurnFromSnapshot(result.snapshot.entriesJson, result.snapshot.runId);
          lastSeq = Math.max(lastSeq, result.snapshot.asOfSeq);
        }
      }
    }
    if (result.activity) {
      setToolStatus(result.activity.toolStatus, result.activity.toolStatusIsCompaction);
    } else if (result.reset) {
      setToolStatus(null, false);
    }
    for (const event of result.events) {
      if (
        suppressedReplayDeltaRuns.size > 0 &&
        isContentDeltaEventType(event.type) &&
        suppressedReplayDeltaRuns.has(readEventRunId(event))
      ) {
        // The turn kept its streamed entries; re-applying a partial replay
        // tail would double-append. Only advance the idempotency cursor.
        const seq = readEventSeq(event);
        if (seq > lastSeq) {
          lastSeq = seq;
        }
        continue;
      }
      applyOne(event);
    }
    // history.get and chat.subscribe race when a conversation is opened.
    // If history painted first, the replay/snapshot above has only now
    // materialized the active turn; run the same guarded replace alignment
    // once more so the persisted copy of that running exchange is removed.
    // This is deliberately gated on a user-bearing active turn: an
    // assistant-only mid-run snapshot cannot be paired safely by position.
    if (
      historyEntries.length > 0 &&
      turns.some(
        (turn) => (turn.phase === "pending" || turn.phase === "streaming") && turn.user !== null,
      )
    ) {
      const aligned = alignHistory({
        historyEntries,
        turns,
        entries: historyEntries,
        mode: "replace",
      });
      if (aligned.changed) {
        historyEntries = aligned.historyEntries;
        turns = aligned.turns;
      }
    }
    lastSeq = Math.max(lastSeq, result.latestSeq);
  };

  return {
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },

    // The rebuild + replay of a (re)subscribe commits as one frame: an
    // intermediate render at the snapshot's older state is exactly the
    // backwards flicker the progress guards exist to prevent.
    applySync: (result) => {
      editResendStash = null;
      batchDepth += 1;
      try {
        applySyncLocked(result);
      } finally {
        batchDepth -= 1;
      }
      schedule(true);
    },

    applyEvent: (event) => {
      applyOne(event);
    },

    addOptimisticUserEntry: ({
      clientRequestId,
      text,
      attachments,
      referencedConversations,
      namedRoleIds,
      baseMessageRef,
    }) => {
      const preRebaseHistoryEntries = historyEntries;
      const preRebaseTurns = turns;
      // The stash may keep this array: replaceTurn must copy before writing.
      if (ownedTurns === preRebaseTurns) ownedTurns = null;
      const rebased = baseMessageRef ? rebaseFromMessageRef(baseMessageRef) : false;
      if (rebased) {
        // Both arrays are replaced (never mutated) by the truncation, so the
        // captured references are the intact pre-truncation transcript.
        editResendStash = {
          clientRequestId,
          historyEntries: preRebaseHistoryEntries,
          turns: preRebaseTurns,
        };
      }
      if (findTurnByCri(clientRequestId)) {
        if (rebased) {
          schedule(true);
        }
        return;
      }
      turns = [
        ...turns,
        {
          ...createTurn({ key: `req:${clientRequestId}`, clientRequestId, phase: "pending" }),
          user: {
            id: optimisticUserEntryId(clientRequestId),
            kind: "user",
            text,
            attachments: attachments ?? [],
            referencedConversations: referencedConversations ?? [],
            ...namedRolesField(namedRoleIds),
            timestamp: Date.now(),
          },
        },
      ];
      schedule(true);
    },

    // edit_resend compensation: put back the transcript captured at submit
    // time. Returns false when authoritative data has superseded the stash —
    // the caller then relies on the network history refresh instead.
    restoreEditResendTranscript: (clientRequestId) => {
      if (!editResendStash || editResendStash.clientRequestId !== clientRequestId) {
        return false;
      }
      historyEntries = editResendStash.historyEntries;
      turns = editResendStash.turns;
      editResendStash = null;
      schedule(true);
      return true;
    },

    removeOptimisticUserEntry: (clientRequestId) => {
      const turn = findTurnByCri(clientRequestId);
      if (!turn || turn.folded) {
        return;
      }
      if (turn.entries.length === 0) {
        turns = turns.filter((candidate) => candidate !== turn);
      } else if (turn.user) {
        // Keep the run's content but settle a headless pending turn — it can
        // never bind again, and a lingering pending turn would block the
        // idle history enrich.
        replaceTurn(turn, {
          ...turn,
          user: null,
          phase: turn.phase === "streaming" ? turn.phase : "settled",
        });
      } else {
        return;
      }
      schedule(true);
    },

    appendLocalError: (message) => {
      const alreadyShown = turns.some(
        (turn) =>
          !turn.folded && turn.entries.some((entry) => entryErrorText(entry) === message.trim()),
      );
      if (alreadyShown) {
        return;
      }
      const turn = createTurn({ key: `local:${localTurnSeq++}`, phase: "settled" });
      const withError = applyEventToTurn(turn, { type: "error", message } as ChatEvent);
      if (withError.entries.length === 0) {
        return;
      }
      turns = [...turns, withError];
      schedule(true);
    },

    applyHistorySnapshot: (entries, options) => {
      editResendStash = null;
      // After a rebase whose anchor was missing, the transcript still renders
      // settled turns the server already deleted. The lag-protective enrich
      // would keep them forever — apply this snapshot as an authoritative
      // replace that drops uncovered ref-less settled turns instead
      // (persist-lag protections for genuinely lagged replies still apply).
      const rebaseReconcile = rebaseDivergent;
      rebaseDivergent = false;
      const result = alignHistory({
        historyEntries,
        turns,
        entries,
        mode: rebaseReconcile ? "replace" : (options?.mode ?? "enrich"),
        rebaseReconcile,
      });
      if (!result.changed) {
        return;
      }
      historyEntries = result.historyEntries;
      turns = result.turns;
      schedule(true);
    },

    foldSettledTurns: () => {
      if (foldSettled(false)) {
        schedule(true);
      }
    },

    flush: () => {
      if (rafId !== null) {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      commit();
    },
  };
}

function isSnapshotChatEntry(value: unknown): value is ChatEntry {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return false;
  }
  const v = value as Record<string, unknown>;
  if (typeof v.id !== "string" || typeof v.kind !== "string") {
    return false;
  }
  switch (v.kind) {
    case "user":
      return typeof v.text === "string" && Array.isArray(v.attachments);
    case "assistant":
    case "thinking":
    case "error":
      return typeof v.text === "string";
    case "tool_call":
      return v.toolCall != null && typeof v.toolCall === "object";
    case "tool_result":
      return v.toolResult != null && typeof v.toolResult === "object";
    case "hosted_search":
      return v.hostedSearch != null && typeof v.hostedSearch === "object";
    default:
      return false;
  }
}

function parseSnapshotEntries(json: string | undefined): ChatEntry[] {
  const raw = typeof json === "string" ? json.trim() : "";
  if (!raw) {
    return [];
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter(isSnapshotChatEntry) : [];
  } catch {
    return [];
  }
}

function parseAuthoritativeSnapshotEntries(json: unknown): ChatEntry[] | null {
  const raw = typeof json === "string" ? json.trim() : "";
  if (!raw) {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(isSnapshotChatEntry) ? parsed : null;
  } catch {
    return null;
  }
}
