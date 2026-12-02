import type { ToolCall, ToolResultMessage } from "@liveagent/ui/lib/chat/agentTypes";
import { isStoppedReply, turnErrorOf } from "@liveagent/ui/lib/chat/assistantStatus";
import { readChildReportRefs } from "@liveagent/ui/lib/chat/childReports";
import {
  assembleContinuousReply,
  type ReplyStitchClass,
  stitchCompactedReplies,
} from "@liveagent/ui/lib/chat/replyContinuity";
import type { SubagentBatchDetails } from "@liveagent/ui/lib/subagents/protocol";
import {
  appendTextDeltaToRound,
  appendThinkingDeltaToRound,
  attachToolResultToRound,
  buildSubagentPlaceholderToolCalls,
  getRoundToolTrace,
  hasRoundContent,
  upsertHostedSearchToRound,
  upsertToolCallToRound,
} from "@/lib/chat/uiMessages";
import {
  type AssistantMeta,
  type ChatEntry,
  type GatewayTranscriptRound,
  hashValue,
  stripRecoveredToolCallMarkup,
} from "@/lib/chatUi";

import type { TranscriptRow, TranscriptRowOrigin, Turn } from "./types";

// The one place transcript rows are built. Consecutive assistant-side
// entries fold into a single assistant row of rounds; rounds without any
// renderable content are dropped, and an assistant row is only emitted when
// at least one round survives — an avatar can therefore never render without
// content next to it.

type AssistantGroupBuilder = {
  id: string;
  rounds: GatewayTranscriptRound[];
  roundIndexByNumber: Map<number, number>;
  timestamp?: number;
};

function createTranscriptRound(groupId: string, round: number): GatewayTranscriptRound {
  return {
    key: `${groupId}:r${round}`,
    round,
    blocks: [],
    runningToolCallIds: [],
  };
}

function ensureAssistantGroup(
  builder: AssistantGroupBuilder | null,
  seedEntryId: string,
): AssistantGroupBuilder {
  if (builder) return builder;
  return {
    id: `ag:${seedEntryId}`,
    rounds: [],
    roundIndexByNumber: new Map<number, number>(),
  };
}

function ensureTranscriptRound(
  builder: AssistantGroupBuilder,
  requestedRound?: number,
): GatewayTranscriptRound {
  const roundNumber = requestedRound ?? builder.rounds[builder.rounds.length - 1]?.round ?? 1;
  const existingIndex = builder.roundIndexByNumber.get(roundNumber);
  if (existingIndex !== undefined) {
    return builder.rounds[existingIndex];
  }

  const nextRound = createTranscriptRound(builder.id, roundNumber);
  builder.roundIndexByNumber.set(roundNumber, builder.rounds.length);
  builder.rounds.push(nextRound);
  return nextRound;
}

function updateTranscriptRound(
  builder: AssistantGroupBuilder,
  roundNumber: number,
  updater: (round: GatewayTranscriptRound) => GatewayTranscriptRound,
) {
  const round = ensureTranscriptRound(builder, roundNumber);
  const index = builder.roundIndexByNumber.get(round.round) ?? 0;
  builder.rounds[index] = updater(round);
}

function collapseThinking(round: GatewayTranscriptRound): GatewayTranscriptRound {
  if (!round.thinkingOpen) return round;
  return { ...round, thinkingOpen: false };
}

function mergeAssistantMeta(
  current: AssistantMeta | undefined,
  next: AssistantMeta | undefined,
): AssistantMeta | undefined {
  if (!next) return current;
  return { ...(current ?? {}), ...next };
}

function findToolCallInRound(round: GatewayTranscriptRound, toolCallId: string) {
  return getRoundToolTrace(round).find((item) => item.toolCall.id === toolCallId)?.toolCall;
}

function findPendingToolCallByName(round: GatewayTranscriptRound, name: string) {
  const trace = getRoundToolTrace(round);
  for (let index = trace.length - 1; index >= 0; index -= 1) {
    const item = trace[index];
    if (!item) continue;
    if (item.toolCall.name === name && !item.toolResult) {
      return item.toolCall;
    }
  }
  return undefined;
}

function resolveToolCallForResult(
  builder: AssistantGroupBuilder,
  roundNumber: number,
  toolResult: ToolResultMessage,
): ToolCall {
  const requestedRound = ensureTranscriptRound(builder, roundNumber);
  const byId = toolResult.toolCallId && findToolCallInRound(requestedRound, toolResult.toolCallId);
  if (byId) {
    return byId;
  }

  const byName =
    toolResult.toolName && findPendingToolCallByName(requestedRound, toolResult.toolName);
  if (byName) {
    return byName;
  }

  for (let index = builder.rounds.length - 1; index >= 0; index -= 1) {
    const round = builder.rounds[index];
    if (!round) continue;
    const candidateById =
      toolResult.toolCallId && findToolCallInRound(round, toolResult.toolCallId);
    if (candidateById) {
      return candidateById;
    }
    const candidateByName =
      toolResult.toolName && findPendingToolCallByName(round, toolResult.toolName);
    if (candidateByName) {
      return candidateByName;
    }
  }

  return {
    type: "toolCall",
    id: toolResult.toolCallId || `orphan:${hashValue([toolResult.toolName, toolResult.content])}`,
    name: toolResult.toolName || "Tool",
    arguments: {},
  } as ToolCall;
}

function asSubagentBatchDetails(details: unknown): SubagentBatchDetails | null {
  const record = details && typeof details === "object" ? (details as Record<string, unknown>) : {};
  return record.kind === "subagent_batch" && Array.isArray(record.agents)
    ? (record as unknown as SubagentBatchDetails)
    : null;
}

// The batch result is addressed to the parent Agent call, which is never
// stored as a block (it is expanded into per-agent cards), so id/name lookups
// in resolveToolCallForResult would mis-bind it to a pending card. Synthesize
// the parent call instead; attachToolResultToRound expands an ok batch into
// cards and keeps a rejected batch visible as an error block.
// Mirrors the desktop live round: a running tool card shows the latest output
// snapshot until its result arrives (attaching the result drops liveOutput).
function withToolLiveOutput(
  round: GatewayTranscriptRound,
  toolCallId: string | undefined,
  liveOutput: string | undefined,
): GatewayTranscriptRound {
  if (!toolCallId || !liveOutput) {
    return round;
  }
  const index = round.blocks.findIndex(
    (block) => block.kind === "tool" && block.item.toolCall.id === toolCallId,
  );
  const block = index >= 0 ? round.blocks[index] : undefined;
  if (block?.kind !== "tool" || block.item.toolResult || block.item.liveOutput === liveOutput) {
    return round;
  }
  const blocks = round.blocks.slice();
  blocks[index] = { kind: "tool", item: { ...block.item, liveOutput } };
  return { ...round, blocks };
}

function buildParentAgentToolCallForBatchResult(toolResult: ToolResultMessage): ToolCall {
  return {
    type: "toolCall",
    id: toolResult.toolCallId || `orphan:${hashValue([toolResult.toolName, toolResult.content])}`,
    name: toolResult.toolName || "Agent",
    arguments: {},
  } as ToolCall;
}

export function buildRowsFromEntries(
  entries: ChatEntry[],
  origin: TranscriptRowOrigin,
): TranscriptRow[] {
  return stitchCompactedRows(buildRawRowsFromEntries(entries, origin));
}

function classifyRow(row: TranscriptRow): ReplyStitchClass {
  if (row.kind === "assistant") return "assistant";
  if (row.kind === "checkpoint") return "checkpoint";
  return "other";
}

// A compaction that fires inside a reply is persisted as
// `assistant → checkpoint → assistant` with no user entry between the
// halves. The raw pass emits that as two assistant rows around a card;
// this pass folds the chain into ONE assistant row whose round list carries
// the checkpoint as a zero-block seam round, so the reply renders with one
// avatar, one processing trace (seam milestone inline) and one footer.
// A checkpoint that ends the chain — idle manual compaction, a run stopped
// right after compacting — stays a standalone divider card. Round keys
// already carry a group-unique prefix, so no positional re-keying.
export function stitchCompactedRows(rows: TranscriptRow[]): TranscriptRow[] {
  const groups = stitchCompactedReplies(rows, classifyRow);
  if (groups.every((group) => group.kind === "single")) return rows;
  const stitched: TranscriptRow[] = [];
  for (const group of groups) {
    if (group.kind === "single") {
      stitched.push(group.item);
      continue;
    }
    const leader = group.items[0];
    if (!leader || leader.kind !== "assistant") continue;
    if (group.items.length === 1) {
      stitched.push(leader);
      continue;
    }
    const reply = assembleContinuousReply<TranscriptRow, GatewayTranscriptRound>(group.items, {
      classify: classifyRow,
      roundsOf: (row) => (row.kind === "assistant" ? row.rounds : []),
      seamOf: (row) => {
        if (row.kind !== "checkpoint") throw new Error("seamOf called on a non-checkpoint row");
        return row;
      },
      rekeyParts: false,
    });
    let timestamp = leader.timestamp;
    let turnKey = leader.turnKey;
    for (const item of group.items) {
      if (item.kind !== "assistant") continue;
      if (item.timestamp !== undefined) timestamp = item.timestamp;
      if (item.turnKey !== undefined) turnKey = item.turnKey;
    }
    stitched.push({
      ...leader,
      rounds: reply.rounds as GatewayTranscriptRound[],
      timestamp,
      ...(turnKey !== undefined ? { turnKey } : {}),
    });
  }
  return stitched;
}

function buildRawRowsFromEntries(
  entries: ChatEntry[],
  origin: TranscriptRowOrigin,
): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  let assistantGroup: AssistantGroupBuilder | null = null;

  const flushAssistantGroup = () => {
    if (!assistantGroup) {
      return;
    }
    // The content gate: rounds that never produced anything renderable
    // (meta-only token carriers, empty leading flushes) are dropped, and a
    // group whose every round dropped emits no row at all. A failed round keeps
    // its error even without content, and a turn stopped before any output
    // keeps its stop so the transcript can say so.
    const rounds = assistantGroup.rounds.filter(
      (round) => hasRoundContent(round) || turnErrorOf([round]) !== null || isStoppedReply([round]),
    );
    if (rounds.length > 0) {
      rows.push({
        key: assistantGroup.id,
        origin,
        kind: "assistant",
        rounds,
        timestamp: assistantGroup.timestamp,
      });
    }
    assistantGroup = null;
  };

  for (const entry of entries) {
    if (entry.kind === "user" || entry.kind === "checkpoint" || entry.kind === "error") {
      flushAssistantGroup();
      if (entry.kind === "user") {
        // Snapshot entries arrive unparsed: report refs count only in their validated shape.
        const childReports = entry.backgroundNotice
          ? readChildReportRefs(entry.childReports)
          : undefined;
        rows.push({
          key: entry.id,
          origin,
          kind: "user",
          text: entry.text,
          attachments: entry.attachments,
          referencedConversations: entry.referencedConversations ?? [],
          ...(entry.namedRoleIds?.length ? { namedRoleIds: entry.namedRoleIds } : {}),
          messageRef: entry.messageRef,
          timestamp: entry.timestamp,
          ...(entry.backgroundNotice ? { backgroundNotice: true } : {}),
          ...(entry.delegatedTask ? { delegatedTask: true } : {}),
          ...(childReports ? { childReports } : {}),
        });
      } else if (entry.kind === "checkpoint") {
        rows.push({
          key: entry.id,
          origin,
          kind: "checkpoint",
          content: entry.content,
          summaryId: entry.summaryId,
          coveredMessageCount: entry.coveredMessageCount,
          generatedBy: entry.generatedBy,
          contextUsageTokens: entry.contextUsageTokens,
          timestamp: entry.timestamp,
        });
      } else {
        rows.push({ key: entry.id, origin, kind: "error", text: entry.text });
      }
      continue;
    }

    assistantGroup = ensureAssistantGroup(assistantGroup, entry.id);
    const roundNumber =
      entry.round ?? assistantGroup.rounds[assistantGroup.rounds.length - 1]?.round ?? 1;

    if (entry.kind === "assistant") {
      if (entry.timestamp) {
        assistantGroup.timestamp = entry.timestamp;
      }
      updateTranscriptRound(assistantGroup, roundNumber, (round) => {
        let nextRound = round;
        if (entry.text !== "") {
          nextRound = appendTextDeltaToRound(
            collapseThinking(nextRound),
            entry.text,
          ) as GatewayTranscriptRound;
        }
        const meta = mergeAssistantMeta(nextRound.meta, entry.meta);
        return {
          ...nextRound,
          meta:
            entry.usageMark && meta ? { ...meta, usageBlockCount: nextRound.blocks.length } : meta,
        };
      });
      continue;
    }

    if (entry.kind === "thinking") {
      const sanitizedThinking = stripRecoveredToolCallMarkup(entry.text);
      const replayTokenUnits =
        typeof entry.replayTokenUnits === "number" &&
        Number.isFinite(entry.replayTokenUnits) &&
        entry.replayTokenUnits > 0
          ? Math.ceil(entry.replayTokenUnits)
          : 0;
      if (sanitizedThinking === "" && replayTokenUnits <= 0) {
        continue;
      }
      updateTranscriptRound(assistantGroup, roundNumber, (round) => {
        const next = sanitizedThinking
          ? (appendThinkingDeltaToRound(round, sanitizedThinking) as GatewayTranscriptRound)
          : round;
        if (replayTokenUnits <= 0) {
          return { ...next, thinkingOpen: true };
        }
        const blocks = next.blocks.slice();
        const last = blocks[blocks.length - 1];
        if (last?.kind === "thinking") {
          blocks[blocks.length - 1] = {
            ...last,
            replayTokenUnits: (last.replayTokenUnits ?? 0) + replayTokenUnits,
          };
        } else {
          blocks.push({
            kind: "thinking",
            id: `th-replay-${round.round}`,
            text: "",
            replayTokenUnits,
          });
        }
        return { ...next, blocks, thinkingOpen: true };
      });
      continue;
    }

    if (entry.kind === "tool_call") {
      updateTranscriptRound(assistantGroup, roundNumber, (round) => {
        const visibleToolCalls = buildSubagentPlaceholderToolCalls(entry.toolCall);
        const runningCandidateIds =
          visibleToolCalls.length > 0
            ? visibleToolCalls.map((toolCall) => toolCall.id)
            : entry.toolCall.id
              ? [entry.toolCall.id]
              : [];
        const withToolCall = withToolLiveOutput(
          upsertToolCallToRound(collapseThinking(round), entry.toolCall) as GatewayTranscriptRound,
          entry.toolCall.id,
          entry.liveOutput,
        );
        const visibleToolCallIds = new Set(
          getRoundToolTrace(withToolCall)
            .map((item) => item.toolCall.id)
            .filter((id): id is string => Boolean(id)),
        );
        const runningToolCallIds = [...withToolCall.runningToolCallIds];
        for (const id of runningCandidateIds) {
          if (visibleToolCallIds.has(id) && !runningToolCallIds.includes(id)) {
            runningToolCallIds.push(id);
          }
        }
        return { ...withToolCall, runningToolCallIds };
      });
      continue;
    }

    if (entry.kind === "hosted_search") {
      updateTranscriptRound(assistantGroup, roundNumber, (round) => {
        const nextRound = upsertHostedSearchToRound(
          collapseThinking(round),
          entry.hostedSearch,
        ) as GatewayTranscriptRound;
        const visibleToolCallIds = new Set(
          getRoundToolTrace(nextRound)
            .map((item) => item.toolCall.id)
            .filter((id): id is string => Boolean(id)),
        );
        return {
          ...nextRound,
          runningToolCallIds: nextRound.runningToolCallIds.filter((id) =>
            visibleToolCallIds.has(id),
          ),
        };
      });
      continue;
    }

    if (entry.kind === "tool_result") {
      const batchDetails = asSubagentBatchDetails(entry.toolResult.details);
      const toolCall = batchDetails
        ? buildParentAgentToolCallForBatchResult(entry.toolResult)
        : resolveToolCallForResult(assistantGroup, roundNumber, entry.toolResult);
      // A batch result settles the parent and every derived card id (ok
      // batches upgrade the cards in place; rejected batches drop them).
      const settledCardIdPrefix = batchDetails ? `${toolCall.id}:agent:` : null;
      updateTranscriptRound(assistantGroup, roundNumber, (round) => {
        const withResult = attachToolResultToRound(
          collapseThinking(round),
          toolCall,
          entry.toolResult,
        ) as GatewayTranscriptRound;
        return {
          ...withResult,
          runningToolCallIds: withResult.runningToolCallIds.filter(
            (id) =>
              id !== toolCall.id && !(settledCardIdPrefix && id.startsWith(settledCardIdPrefix)),
          ),
        };
      });
    }
  }

  flushAssistantGroup();
  return rows;
}

const EMPTY_RUNNING_TOOL_CALL_IDS: string[] = [];

function normalizeSettledRound(round: GatewayTranscriptRound): GatewayTranscriptRound {
  if (round.runningToolCallIds.length === 0 && round.thinkingOpen === undefined) {
    return round;
  }
  return { ...round, runningToolCallIds: EMPTY_RUNNING_TOOL_CALL_IDS, thinkingOpen: undefined };
}

// Live-only round state (running spinners, auto-opened thinking) is cleared
// once at row build time — rows are cached per turn/history-entries identity,
// so renderers receive stable, already-normalized round objects instead of
// cloning per render.
export function normalizeSettledRowRounds(rows: TranscriptRow[]): TranscriptRow[] {
  return rows.map((row) =>
    row.kind === "assistant" ? { ...row, rounds: row.rounds.map(normalizeSettledRound) } : row,
  );
}

// A turn's rows: the user bubble first, then its run's assistant content —
// derived from one object, so the order is fixed by construction.
export function buildTurnRows(turn: Turn): TranscriptRow[] {
  const rows: TranscriptRow[] = [];
  if (turn.user) {
    rows.push({
      key: turn.user.id,
      origin: "stream",
      kind: "user",
      text: turn.user.text,
      attachments: turn.user.attachments,
      referencedConversations: turn.user.referencedConversations ?? [],
      ...(turn.user.namedRoleIds?.length ? { namedRoleIds: turn.user.namedRoleIds } : {}),
      ...(turn.user.droppedRoles?.length ? { droppedRoles: turn.user.droppedRoles } : {}),
      messageRef: turn.user.messageRef,
      timestamp: turn.user.timestamp,
    });
  }
  const settled = turn.phase === "settled";
  for (const row of buildRowsFromEntries(turn.entries, "stream")) {
    const withTurnKey = row.kind === "assistant" ? { ...row, turnKey: turn.key } : row;
    rows.push(
      settled && withTurnKey.kind === "assistant"
        ? { ...withTurnKey, rounds: withTurnKey.rounds.map(normalizeSettledRound) }
        : withTurnKey,
    );
  }
  return rows;
}

// Row keys feed React reconciliation and the virtualizer's measurement cache;
// a duplicate key collapses row positions onto each other. Ids are unique by
// construction, but this single canonical pass makes the guarantee local to
// the builder instead of distributed across every producer. Pass `seen` to
// dedupe one region against keys already taken by another.
//
// Checkpoint rows are the exception to rename-on-collision: their id is a
// content identity (`checkpoint-<summaryId>`), so a colliding checkpoint is
// the SAME logical card seen from two sources — the history region and the
// (user-less) manual-compaction turn that streamed it. Renaming would render
// the card twice; the later copy is dropped instead (region order puts the
// history copy first, and the shared key keeps React/measurement identity
// stable when the rendering source flips).
type RowKeyRegistry = {
  has(key: string): boolean;
  add(key: string): unknown;
};

export function dedupeRowKeys(
  rows: TranscriptRow[],
  seen: RowKeyRegistry = new Set<string>(),
): TranscriptRow[] {
  let next: TranscriptRow[] | null = null;
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (!row) continue;
    if (seen.has(row.key)) {
      if (row.kind === "checkpoint") {
        next ??= rows.slice(0, index);
        continue;
      }
      let suffix = 2;
      while (seen.has(`${row.key}#${suffix}`)) {
        suffix += 1;
      }
      const key = `${row.key}#${suffix}`;
      next ??= rows.slice(0, index);
      next.push({ ...row, key });
      seen.add(key);
      continue;
    }
    seen.add(row.key);
    next?.push(row);
  }
  return next ?? rows;
}

/**
 * 运行中回合的计时起点：只认紧挨在 live 回复之前、属于本回合的用户消息。
 * 回复先于用户消息到达（store 建出 `user: null` 的 live 回合）时，往前会
 * 越过上一轮回复摸到旧用户消息，用它计时会让「处理中」跳成旧消息的年龄；
 * 此时返回 undefined，由 work trace 退回挂载时刻。
 */
export function findLiveTurnStartTimestamp(
  rows: readonly TranscriptRow[],
  assistantIndex: number,
): number | undefined {
  for (let index = assistantIndex - 1; index >= 0; index -= 1) {
    const row = rows[index];
    if (row?.kind === "user") return row.timestamp;
    if (row?.kind !== "checkpoint") return undefined;
  }
  return undefined;
}
