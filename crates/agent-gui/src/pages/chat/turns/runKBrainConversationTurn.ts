import type {
  AssistantMessage,
  Message,
  ToolCall,
  ToolResultMessage,
} from "@liveagent/app/lib/agentTypes";
import {
  ASK_USER_QUESTION_TOOL_NAME,
  kbrainQuestionAnswerPayload,
} from "@liveagent/ui/lib/chat/askUserQuestion";
import type { ComposerTurnCommand } from "@liveagent/ui/lib/chat/composerCommands";
import { recordHtmlPreviews } from "@liveagent/ui/lib/chat/htmlPreviews";
import {
  MCP_ELICITATION_DETAILS_KEY,
  MCP_ELICITATION_SYNTHETIC_ARG_KEYS,
} from "@liveagent/ui/lib/chat/mcpElicitation";
import {
  resolveKBrainPermissionMode,
  resolveKBrainRunSandbox,
} from "@liveagent/ui/lib/chat/permissionModes";
import {
  readStartSessionApprovalDetail,
  START_SESSION_TOOL_NAME,
} from "@liveagent/ui/lib/chat/startSession";
import {
  approvalPreviewFromKBrain,
  approvalPreviewFromToolCall,
  clampApprovalText,
  TOOL_APPROVAL_PENDING_ARG,
} from "@liveagent/ui/lib/chat/toolApprovalArgs";
import { normalizeChildSessionLimit } from "@liveagent/ui/lib/settings/normalizers";
import { appendMessagesToConversation } from "../../../lib/chat/conversation/conversationState";
import { buildConversationStateFromWindow } from "../../../lib/chat/history/chatHistory";
import {
  appendTextDeltaToRound,
  appendThinkingDeltaToRound,
  attachToolResultToRound,
  collapseThinking,
  type LiveRound,
  setToolLiveOutputInRound,
  updateLiveRound,
  upsertHostedSearchToRound,
  upsertToolCallToRound,
} from "../../../lib/chat/messages/uiMessages";
import { createKBrainClient } from "../../../lib/kbrain/client";
import { kbrainReferencedConversations } from "../../../lib/kbrain/conversationReferences";
import { settleGoalAfterTurn } from "../../../lib/kbrain/goalSettle";
import {
  publishGoalState,
  readGoalState as readStoredGoalState,
} from "../../../lib/kbrain/goalStore";
import { getKBrainHistoryWindow } from "../../../lib/kbrain/history";
import { mergeUnacceptedKBrainInputs, protectKBrainInput } from "../../../lib/kbrain/historySync";
import { getKBrainSessionId } from "../../../lib/kbrain/mapping";
import { kbrainRunMcpServerIds } from "../../../lib/kbrain/mcp";
import { kbrainReferencedRoles } from "../../../lib/kbrain/roleReferences";
import { isKBrainHtmlPreviewsPreferred } from "../../../lib/kbrain/sandboxedUiPreferences";
import { kbrainPromptText } from "../../../lib/kbrain/sessionTitle";
import { canonicalKBrainToolPolicies } from "../../../lib/kbrain/toolPolicies";
import { type KBrainPermissionAutoResolved, runKBrainTurn } from "../../../lib/kbrain/turn";
import type {
  KBrainGoalState,
  KBrainQuestionAnswer,
  KBrainQuestionRequest,
  KBrainRunOptions,
} from "../../../lib/kbrain/types";
import { restoreUnpersistedReply } from "../../../lib/kbrain/unpersistedReply";
import {
  resolveUploadStagingRoot,
  withUploadStagingRoot,
} from "../../../lib/kbrain/uploadStagingRoot";
import {
  ingestKBrainSubagentEvent,
  linkKBrainSubagentToolCalls,
  noteKBrainSubagentTurnEnded,
  noteKBrainSubagentTurnStarted,
} from "../../../lib/subagents/kbrainSubagentStore";
import { requestBackendQuestion } from "../../../lib/tools/askUserQuestionTools";
import {
  clearMcpElicitationsForConversation,
  mcpElicitationArgsOverlay,
  recordMcpElicitationResolution,
  registerMcpElicitation,
} from "../../../lib/tools/mcpElicitations";
import { recordPermissionAutoResolved } from "../../../lib/tools/permissionAutoResolved";
import { projectBackendPlan } from "../../../lib/tools/planModeTools";
import { hasPendingToolApproval, requestToolApproval } from "../../../lib/tools/toolApproval";
import { followParentRun, followStartedChildSession } from "../childSessions/followRun";
import {
  buildGatewayToolCallPreviewArguments,
  withoutApprovalSyntheticArgs,
} from "./gatewayToolPreview";
import type { RunAgentConversationTurnParams } from "./runAgentConversationTurn";
import type { RunTextConversationTurnParams } from "./runTextConversationTurn";

// The bar menu names the rules "allow for this session" stores; an interpreter rule can be
// as long as the command, so the label is cut.
const SESSION_SCOPE_LABEL_MAX_CHARS = 300;
/** How long a follow waits for K-brain to report the run it should attach to. */
const FOLLOW_ATTACH_TIMEOUT_MS = 10_000;

type Params = RunAgentConversationTurnParams | RunTextConversationTurnParams;

export function canonicalRunOptions(params: Params, uploadsRoot?: string): KBrainRunOptions {
  const agentMode = "effectiveWorkdir" in params;
  const workspaceRoots = [
    {
      path: agentMode ? params.effectiveWorkdir : (params.conversationCwd ?? ""),
      access: "write" as const,
    },
    ...(agentMode
      ? (params.additionalRoots ?? []).map((root) => ({ path: root.path, access: root.access }))
      : []),
  ].filter((root) => root.path.trim());
  const roots = withUploadStagingRoot(workspaceRoots, uploadsRoot);
  const configured = agentMode ? params.getToolPolicies?.() : undefined;
  // Only policies for tools K-brain registers may be forwarded; a stale entry for a
  // frontend-only tool (e.g. Browser) would otherwise reject every run.
  const policies = canonicalKBrainToolPolicies(configured);
  const safety = agentMode && "commandSafetyMode" in params ? params.commandSafetyMode : undefined;
  const reasoning = params.runtime.reasoning;
  const sandbox = agentMode ? resolveKBrainRunSandbox(safety) : undefined;
  const mcpServerIds = agentMode ? kbrainRunMcpServerIds(params.mcpServerIds) : undefined;
  // The client drops referenced_conversations unless the backend advertises the capability.
  const referencedConversations = agentMode
    ? kbrainReferencedConversations(params.referencedConversations, params.conversationId)
    : [];
  // Plan mode opens no child sessions, so it names no roles; the tokens stay in the text.
  const referencedRoles =
    agentMode && params.planModeEnabled !== true
      ? kbrainReferencedRoles(params.referencedRoles)
      : [];
  return {
    mode: agentMode ? "agent" : "chat",
    ...(reasoning ? { reasoning } : {}),
    search: params.runtime.nativeWebSearchEnabled === true ? "enabled" : "disabled",
    approval_policy: safety === "auto" ? "auto" : "ask",
    permission_mode: resolveKBrainPermissionMode(
      safety,
      agentMode && params.planModeEnabled === true,
    ),
    ...(roots.length ? { workspace_roots: roots } : {}),
    ...(sandbox ? { sandbox } : {}),
    ...(Object.keys(policies).length ? { tools: { policies } } : {}),
    ...(mcpServerIds ? { mcp_server_ids: mcpServerIds } : {}),
    ...(referencedConversations.length
      ? { referenced_conversations: referencedConversations }
      : {}),
    ...(agentMode && params.planModeEnabled !== undefined
      ? { plan_mode_enabled: params.planModeEnabled }
      : {}),
    // The client drops both unless the backend advertises model_child_sessions. agent_roles
    // says the cards show roles; it and referenced_roles go only with capability agent_roles.
    ...(agentMode
      ? {
          child_sessions: true,
          child_session_limit: normalizeChildSessionLimit(params.childSessionLimit),
          agent_roles: true,
        }
      : {}),
    ...(referencedRoles.length ? { referenced_roles: referencedRoles } : {}),
  };
}

/**
 * The StartSession suggestion card: only K-brain's detail.kind "start_session". Its generic
 * StartSession gate has no detail and keeps the plain bar (it does not know reason do_here).
 */
function startSessionApprovalDetail(detail: unknown) {
  const card = readStartSessionApprovalDetail(detail);
  return card ? { detail: card } : {};
}

function turnCommandParams(
  command: ComposerTurnCommand | undefined,
  attachClientRequestId: string | undefined,
) {
  if (attachClientRequestId) return { attachClientRequestId };
  if (command?.kind === "goal") {
    return {
      goal:
        command.action === "set"
          ? { action: "set" as const, goal: command.goal }
          : { action: "resume" as const },
    };
  }
  if (command?.kind === "prompt") return { promptCommand: true };
  return {};
}

export async function runKBrainConversationTurn(params: Params): Promise<void> {
  let round = 1;
  const { transcriptStore, gatewayBridgeEvents, hookLifecycle, cancellation } = params;
  // Following a run K-brain started: there is no local prompt; the run's own history carries
  // its user message, and the turn only attaches to the run.
  const follow = ("followClientRequestId" in params && params.followClientRequestId?.trim()) || "";
  const context = params.buildPreparedContext(params.getNextConversationState(), undefined, {
    includeUploadedFilesMetadata: true,
  });
  const user = follow
    ? undefined
    : context.messages.filter((message) => message.role === "user").at(-1);
  const prompt = kbrainPromptText(user);
  const results = new Map<string, ToolResultMessage>();
  const calls = new Map<string, ToolCall>();
  const callRounds = new Map<string, number>();
  const approvalController = new AbortController();
  const cancelApprovals = () => approvalController.abort();
  cancellation.userStop.signal.addEventListener("abort", cancelApprovals, {
    once: true,
  });
  const update = (apply: (round: LiveRound) => LiveRound) => {
    params.batchLiveRoundsUpdate((previous) => {
      const rounds = previous.some((item) => item.round === round)
        ? previous
        : [
            ...previous,
            {
              key: `r${round}`,
              round,
              blocks: [],
              runningToolCallIds: [],
              thinkingOpen: false,
            },
          ];
      return updateLiveRound(rounds, round, apply);
    }, transcriptStore);
  };
  const status = (value: string | null) => {
    if ("updateGatewayBridgeToolStatus" in params) params.updateGatewayBridgeToolStatus(value);
    else {
      params.updateToolStatus(value, transcriptStore);
      gatewayBridgeEvents.queueToolStatus(value);
    }
  };
  // Calls K-brain allowed without asking, keyed by tool call; the marker can arrive
  // before or after the call itself.
  const autoResolvedCallIds = new Set<string>();
  const pushGatewayToolCall = (call: ToolCall) => {
    gatewayBridgeEvents.queueEvent({
      type: "tool_call",
      id: call.id,
      name: call.name,
      arguments: buildGatewayToolCallPreviewArguments(call, params.conversationId),
      conversation_id: params.conversationId,
      round: callRounds.get(call.id) ?? round,
    });
  };
  // The call as the live transcript shows it: the model's arguments without any
  // elicitation keys of its own, plus the forms the desktop store holds for it.
  const withElicitationArgs = (call: ToolCall): ToolCall => {
    const overlay = mcpElicitationArgsOverlay(call.id);
    const args = call.arguments ?? {};
    const hasModelKeys = MCP_ELICITATION_SYNTHETIC_ARG_KEYS.some((key) => key in args);
    if (!hasModelKeys && Object.keys(overlay).length === 0) return call;
    const stripped = Object.fromEntries(
      Object.entries(args).filter(
        ([key]) => !(MCP_ELICITATION_SYNTHETIC_ARG_KEYS as readonly string[]).includes(key),
      ),
    );
    return { ...call, arguments: { ...stripped, ...overlay } };
  };
  // Re-renders a call after its elicitation forms changed, locally and on the WebUI.
  const syncElicitationCall = (toolCallId: string) => {
    const call = calls.get(toolCallId);
    const callRound = callRounds.get(toolCallId);
    if (!call || callRound === undefined) return;
    if (!results.has(toolCallId)) {
      params.batchLiveRoundsUpdate(
        (previous) =>
          updateLiveRound(previous, callRound, (target) =>
            upsertToolCallToRound(target, withElicitationArgs(call)),
          ),
        transcriptStore,
      );
    }
    pushGatewayToolCall(call);
  };
  const onToolCall = (call: ToolCall) => {
    calls.set(call.id, call);
    callRounds.set(call.id, round);
    linkKBrainSubagentToolCalls(params.conversationId, [call]);
    update((target) => ({
      ...upsertToolCallToRound(collapseThinking(target), withElicitationArgs(call)),
      runningToolCallIds: [...new Set([...target.runningToolCallIds, call.id])],
    }));
    gatewayBridgeEvents.queueEvent({
      type: "tool_call",
      id: call.id,
      name: call.name,
      // AskUserQuestion carries the pending marker from the start, so WebUI keeps the
      // card closed until K-brain registers the question.
      arguments:
        autoResolvedCallIds.has(call.id) || call.name === ASK_USER_QUESTION_TOOL_NAME
          ? buildGatewayToolCallPreviewArguments(call, params.conversationId)
          : withoutApprovalSyntheticArgs(call.arguments),
      conversation_id: params.conversationId,
      round,
    });
  };
  const onPermissionAutoResolved = (resolved: KBrainPermissionAutoResolved) => {
    const { toolCallId, ...marker } = resolved;
    if (!recordPermissionAutoResolved(toolCallId, marker)) return;
    autoResolvedCallIds.add(toolCallId);
    const call = calls.get(toolCallId);
    if (call) pushGatewayToolCall(call);
  };
  const projectToolResult = (call: ToolCall, result: ToolResultMessage) => {
    const prior = results.get(call.id);
    const enriched =
      prior?.details && !result.details ? { ...result, details: prior.details } : result;
    results.set(call.id, enriched);
    update((target) => ({
      ...attachToolResultToRound(target, withElicitationArgs(call), enriched),
      runningToolCallIds: target.runningToolCallIds.filter((id) => id !== call.id),
    }));
    // WebUI reads `content`/`isError` and attaches the result in the call's round;
    // an Image call also needs its display_image details to render at all.
    // MCP elicitation records (sensitive values already removed by K-brain) go along so
    // the WebUI shows the same summaries.
    const elicitationRecords = (enriched.details as Record<string, unknown> | undefined)?.[
      MCP_ELICITATION_DETAILS_KEY
    ];
    const displayImage =
      (enriched.details as { kind?: unknown } | undefined)?.kind === "display_image"
        ? { details: enriched.details }
        : Array.isArray(elicitationRecords)
          ? { details: { [MCP_ELICITATION_DETAILS_KEY]: elicitationRecords } }
          : {};
    gatewayBridgeEvents.queueEvent({
      type: "tool_result",
      id: call.id,
      name: call.name,
      content: result.content,
      isError: result.isError === true,
      ...displayImage,
      conversation_id: params.conversationId,
      round: callRounds.get(call.id) ?? round,
    });
  };
  const onToolResult = (call: ToolCall, result: ToolResultMessage) => {
    // A started child session's first turn runs in K-brain; show it like a local one.
    if (call.name === START_SESSION_TOOL_NAME && !result.isError) followStartedChildSession(result);
    if (call.name === "ExitPlanMode" && !result.isError) {
      projectToolResult(call, {
        ...result,
        details: projectBackendPlan(params.conversationId, call),
      });
    } else projectToolResult(call, result);
  };
  // 运行中命令的输出快照只更新实时轮次里的工具卡，不进历史；WebUI 收到同一份
  // 完整快照（替换而非追加），工具结果到达后忽略。
  const onToolOutput = (toolCallId: string, output: string) => {
    if (results.has(toolCallId)) return;
    const callRound = callRounds.get(toolCallId);
    if (callRound === undefined) return;
    params.batchLiveRoundsUpdate(
      (previous) =>
        updateLiveRound(previous, callRound, (target) =>
          setToolLiveOutputInRound(target, toolCallId, output),
        ),
      transcriptStore,
    );
    gatewayBridgeEvents.queueEvent({
      type: "tool_output",
      id: toolCallId,
      output,
      round: callRound,
      conversation_id: params.conversationId,
    });
  };
  hookLifecycle.startAgent();
  const command = "composerCommand" in params ? params.composerCommand : undefined;
  // 目标续跑：后端在每轮终止前用 goal.updated 给出下一轮的请求标识，这里挂接上去，
  // 直到目标达成、暂停或用户停止。
  // 回调里写入、轮次结束后读取；经函数读取，避免控制流把它收窄成初始值。
  let latestGoalState: KBrainGoalState | undefined;
  // The latest usage.updated report of this goal round's run.
  let liveUsage: AssistantMessage["usage"] | undefined;
  // 目标在等用户回答时，这条普通消息就是回复，后端会把它作为目标的一轮接收。
  // 目标栏先按进行中显示；本轮的去向（达成、再次等待或续跑）以后端事件为准，
  // 结束时再读一次目标对齐。
  const storedGoal = readStoredGoalState(params.conversationId);
  const answersGoal =
    !follow &&
    !command &&
    storedGoal?.status === "paused" &&
    storedGoal.reason === "awaiting_input";
  if (answersGoal && storedGoal) {
    publishGoalState(params.conversationId, { ...storedGoal, status: "active", reason: undefined });
  }
  // 本次发送是否牵涉目标（/goal 指令、续跑轮次或收到进行中的目标状态）；结束时据此对齐。
  let goalInvolved = command?.kind === "goal" || answersGoal;
  const readGoalState = () => latestGoalState;
  const readLiveUsage = () => liveUsage;
  let attachClientRequestId: string | undefined = follow || undefined;
  noteKBrainSubagentTurnStarted(params.conversationId);
  // Keep the original message (including attachments and retry identity), rather
  // than the prepared model-context copy which can strip local metadata.
  const localInput = follow
    ? undefined
    : params
        .getNextConversationState()
        .segments.flatMap((segment) => segment.messages)
        .filter((message) => message.role === "user")
        .at(-1);
  const acceptInput = localInput ? protectKBrainInput(params.conversationId, localInput) : () => {};
  try {
    const uploadsRoot = await resolveUploadStagingRoot();
    for (;;) {
      hookLifecycle.startTurn(round);
      latestGoalState = undefined;
      liveUsage = undefined;
      let accepted = false;
      const assistant = await runKBrainTurn({
        verifyRunLease: gatewayBridgeEvents.verifyRunLease,
        persistRoleDraftPost: round === 1 ? gatewayBridgeEvents.persistRoleDraftPost : undefined,
        onAccepted: () => {
          accepted = true;
          acceptInput();
          gatewayBridgeEvents.onRunAccepted?.();
        },
        locale: params.locale,
        conversationId: params.conversationId,
        sessionId: params.sessionId,
        clientRequestId:
          attachClientRequestId ||
          params.clientRequestId?.trim() ||
          params.trajectoryMessageId ||
          crypto.randomUUID(),
        turnId: !attachClientRequestId
          ? (localInput?.id ??
            (user && "id" in user && typeof user.id === "string" ? user.id : undefined))
          : undefined,
        ...turnCommandParams(command, attachClientRequestId),
        // A child's task is accepted before the parent's tool result arrives; 10 s is ample.
        ...(follow ? { attachTimeoutMs: FOLLOW_ATTACH_TIMEOUT_MS } : {}),
        // A child's run end may start its parent's run to take the report; show that one too.
        onParentRun: followParentRun,
        onGoalUpdate: (state) => {
          latestGoalState = state;
          if (state.status === "active" || state.status === "continuing") goalInvolved = true;
          if ("onGoalUpdate" in params) params.onGoalUpdate?.(state);
        },
        cwd: params.conversationCwd,
        model: {
          provider: params.selectedModel.customProviderId || String(params.providerId),
          model: params.model,
        },
        prompt,
        context,
        options: canonicalRunOptions(params, uploadsRoot),
        signal: cancellation.userStop.signal,
        hook_policy: "backend",
        hook_scope_id: params.conversationId,
        onTextDelta: (delta) => {
          update((target) => appendTextDeltaToRound(collapseThinking(target), delta));
          gatewayBridgeEvents.queueToken(delta, { round });
        },
        onThinkingDelta: (delta) => {
          // thinkingOpen marks the segment as streaming (open, "Thinking"); the next
          // text delta or tool call folds it through collapseThinking.
          update((target) => ({
            ...appendThinkingDeltaToRound(target, delta),
            thinkingOpen: true,
          }));
          gatewayBridgeEvents.queueEvent({
            type: "thinking",
            text: delta,
            round,
            conversation_id: params.conversationId,
          });
        },
        onHostedSearch: (search) => {
          update((target) => upsertHostedSearchToRound(target, search));
          gatewayBridgeEvents.queueEvent({
            type: "hosted_search",
            id: search.id,
            ...(search.provider ? { provider: search.provider } : {}),
            status: search.status,
            queries: search.queries,
            sources: search.sources,
            ...(search.updatedAt === undefined ? {} : { updatedAt: search.updatedAt }),
            round,
            conversation_id: params.conversationId,
          });
        },
        onToolCall,
        onToolResult,
        onToolOutput,
        onUsage: (reported) => {
          // The live round spans every model call of the run; the report covers the
          // blocks it already holds, so the context ring adds only what follows.
          liveUsage = reported;
          update((target) => ({
            ...target,
            meta: { ...target.meta, usage: reported, usageBlockCount: target.blocks.length },
          }));
          gatewayBridgeEvents.queueToken("", { round, usage: reported, usageLive: true });
        },
        onStatus: status,
        onQuestionRequest: async (
          request: KBrainQuestionRequest,
          signal?: AbortSignal,
        ): Promise<KBrainQuestionAnswer[]> => {
          const pending = requestBackendQuestion({
            toolCallId: request.tool_call_id,
            conversationId: params.conversationId,
            questions: request.questions,
            deadlineAt: request.deadline_at,
            signal,
          });
          // Re-push the call when the question registers and when it settles: WebUI
          // reads the pending marker and the backend deadline from its arguments.
          const call = calls.get(request.tool_call_id);
          if (call) pushGatewayToolCall(call);
          let answers: Awaited<typeof pending>;
          try {
            answers = await pending;
          } finally {
            if (call) pushGatewayToolCall(call);
          }
          // Multi-select picks go as selected_labels; the client sends them as joined
          // custom labels to backends without capability question_selected_labels.
          return answers.map(kbrainQuestionAnswerPayload);
        },
        onPermissionRequest: async (request, signal, refusal) => {
          // Link the prompt to its tool row when available. A second waiter on that
          // row, or a permission with no tool call, needs its own Gateway row.
          const call = request.tool_call_id ? calls.get(request.tool_call_id) : undefined;
          const tiedCall =
            call && !hasPendingToolApproval(call.id, params.conversationId) ? call : undefined;
          const approvalCall = tiedCall ?? {
            id: request.permission_id,
            name: request.tool,
            arguments: {},
          };
          const syncGatewayCall = () => {
            gatewayBridgeEvents.queueEvent({
              type: "tool_call",
              id: approvalCall.id,
              name: approvalCall.name,
              arguments: {
                // An empty argument update preserves the previous WebUI preview.
                [TOOL_APPROVAL_PENDING_ARG]: false,
                ...buildGatewayToolCallPreviewArguments(approvalCall, params.conversationId),
              },
              conversation_id: params.conversationId,
              round: callRounds.get(approvalCall.id) ?? round,
            });
          };
          // Backends with permission_rules say which rules "allow and remember" stores;
          // the session item then names those rules instead of the prompt's first
          // segment. K-brain waits for the answer, so the approval has no deadline.
          const rememberRules = request.suggestion?.rules ?? [];
          const approval = requestToolApproval({
            toolCallId: approvalCall.id,
            approvalId: request.permission_id,
            toolName: request.tool,
            summary: [request.command, request.description].filter(Boolean).join("\n\n"),
            conversationId: params.conversationId,
            allowSession: request.options?.some((option) => option.id === "allow_always") === true,
            sessionScope:
              rememberRules.length > 0
                ? clampApprovalText(rememberRules.join(", "), SESSION_SCOPE_LABEL_MAX_CHARS)
                : request.rule,
            sessionWide: request.scope === "session",
            rememberRules,
            defaultScope: request.suggestion?.default_scope,
            // The edit being approved: K-brain's own preview of the change when it sends
            // one, else worked out from the call's full arguments.
            preview:
              approvalPreviewFromKBrain(request.tool, request.preview) ??
              (call ? approvalPreviewFromToolCall(request.tool, call.arguments) : undefined),
            notice: refusal,
            ...startSessionApprovalDetail(request.detail),
            signal: signal
              ? AbortSignal.any([approvalController.signal, signal])
              : approvalController.signal,
            timeoutMs: null,
          });
          syncGatewayCall();
          const settlement = await approval;
          syncGatewayCall();
          if (settlement.kind !== "decided") return "reject";
          if (settlement.decision === "deny") {
            return settlement.reason ? { decision: "reject", reason: settlement.reason } : "reject";
          }
          if (settlement.decision !== "approve_session") return "allow_once";
          // The bar's session item stays a session rule unless a scope was picked.
          const scope = settlement.scope ?? (rememberRules.length > 0 ? "session" : undefined);
          return scope ? { decision: "allow_always", scope } : "allow_always";
        },
        onPermissionAutoResolved,
        onElicitationRequest: (request, answer, signal) => {
          registerMcpElicitation({
            conversationId: params.conversationId,
            request,
            answer,
            signal: AbortSignal.any([approvalController.signal, signal]),
          });
          syncElicitationCall(request.toolCallId);
          // A form closed without a resolution (run ended, stopped) must disappear too.
          signal.addEventListener("abort", () => syncElicitationCall(request.toolCallId), {
            once: true,
          });
        },
        onElicitationResolved: (toolCallId, record) => {
          recordMcpElicitationResolution(params.conversationId, toolCallId, record);
          syncElicitationCall(toolCallId);
        },
        // The client drops html_previews unless the backend advertises it.
        ...(isKBrainHtmlPreviewsPreferred()
          ? {
              onPreviewCreated: (preview) => recordHtmlPreviews(params.conversationId, [preview]),
            }
          : {}),
        onSubagentEvent: (event) =>
          ingestKBrainSubagentEvent(params.conversationId, event.conversation_id, event),
        onSubagent: (subagent) => {
          // Backends that link a subagent to its tool call show it on that call's card.
          if (subagent.parent_tool_call_id) return;
          const id = `kbrain-subagent:${subagent.id}`;
          const call: ToolCall = {
            type: "toolCall",
            id,
            name: "subagent",
            arguments: {
              id: subagent.id,
              description: subagent.description,
              status: subagent.status,
              model: subagent.model,
            },
          };
          onToolCall(call);
          if (["done", "completed", "error", "failed", "cancelled"].includes(subagent.status)) {
            onToolResult(call, {
              role: "toolResult",
              toolCallId: id,
              toolName: call.name,
              content: [
                {
                  type: "text",
                  text: subagent.error || subagent.report || subagent.status,
                },
              ],
              isError: !["done", "completed"].includes(subagent.status),
              timestamp: Date.now(),
            });
          }
        },
      }).catch(async (error: unknown) => {
        // A stop can recover and cancel an accepted run before the transport throws.
        if (accepted) {
          try {
            const history = await getKBrainHistoryWindow(params.conversationId);
            params.applyConversationState(
              mergeUnacceptedKBrainInputs(
                params.conversationId,
                buildConversationStateFromWindow(history),
              ),
            );
          } catch {
            // Keep the local projection; the idle watcher will retry reconciliation.
          }
        }
        throw error;
      });
      const assistantCallIds = new Set(
        assistant.content.filter((block) => block.type === "toolCall").map((block) => block.id),
      );
      const projected: AssistantMessage = {
        ...assistant,
        content: [
          ...assistant.content,
          ...Array.from(calls.values()).filter((call) => !assistantCallIds.has(call.id)),
        ],
      };
      // A run that ends without a final message (stopped, failed) keeps the last live
      // report instead of an empty usage.
      const lastReport = readLiveUsage();
      const finalUsage =
        projected.usage.totalTokens > 0 || !lastReport ? projected.usage : lastReport;
      update((target) => {
        const usageBlockCount = target.meta?.usageBlockCount;
        return {
          ...collapseThinking(target),
          runningToolCallIds: [],
          meta: {
            provider: projected.provider,
            model: projected.model,
            api: projected.api,
            stopReason: projected.stopReason,
            usage: finalUsage,
            ...(usageBlockCount === undefined ? {} : { usageBlockCount }),
          },
        };
      });
      gatewayBridgeEvents.queueToken("", {
        round,
        provider: projected.provider,
        model: projected.model,
        api: projected.api,
        stopReason: projected.stopReason,
        usage: finalUsage,
      });
      if (projected.errorMessage) {
        gatewayBridgeEvents.emitError(projected.errorMessage, undefined, projected.errorDetail);
      }
      let state = appendMessagesToConversation(params.getNextConversationState(), [
        projected,
        ...results.values(),
      ]);
      // Cancelled/failed runs can also commit messages and background-task results.
      // Replace from authority rather than appending replayed messages a second time,
      // keeping the partial or stopped reply K-brain does not store.
      try {
        const restored = restoreUnpersistedReply(
          await getKBrainHistoryWindow(params.conversationId),
          projected,
        );
        // A stopped reply with no stored message is added back by the merge.
        state = mergeUnacceptedKBrainInputs(
          params.conversationId,
          buildConversationStateFromWindow(restored.window),
        );
      } catch (error) {
        gatewayBridgeEvents.emitError(
          `Turn ended, but history refresh failed: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      params.applyConversationState(state);
      const goalState = readGoalState();
      const nextRound =
        !follow &&
        goalState?.status === "continuing" &&
        projected.stopReason === "stop" &&
        !cancellation.userStop.signal.aborted
          ? goalState
          : undefined;
      if (nextRound?.next_client_request_id) {
        // 把刚完成的一轮落进转录区，并先显示后端为下一轮写入的用户消息。这条消息
        // 是后端写的，按通知显示，与历史回读（origin background）一致。
        params.settleLiveTranscript(transcriptStore);
        params.applyConversationState(
          appendMessagesToConversation(state, [
            {
              role: "user",
              content: nextRound.next_prompt ?? "",
              timestamp: Date.now(),
              liveAgentBackgroundNotice: true,
            } as Message,
          ]),
        );
        hookLifecycle.ensureMessageEnded();
        hookLifecycle.endTurn(round);
        round += 1;
        results.clear();
        calls.clear();
        attachClientRequestId = nextRound.next_client_request_id;
        continue;
      }
      params.freezeGatewayFinalProjection(state, true);
      params.settleLiveTranscript(transcriptStore);
      await params.persistConversationWithHistorySync({
        conversationId: params.conversationId,
        sessionId: params.sessionId,
        providerId: projected.provider,
        model: projected.model,
        cwd: "historyCwd" in params ? params.historyCwd : params.conversationCwd,
        state,
        fallbackTitle: params.fallbackTitle,
        createdAt: params.createdAt,
        titlePromise: params.titlePromise,
      });
      break;
    }
  } finally {
    // Rejected remote drafts remain in the browser, including failures during staging.
    if (gatewayBridgeEvents.onRunAccepted) acceptInput();
    if (goalInvolved) {
      void settleGoalAfterTurn({
        client: createKBrainClient(),
        conversationId: params.conversationId,
        sessionId: getKBrainSessionId(params.conversationId),
        stopped: cancellation.userStop.signal.aborted,
        publish: publishGoalState,
      });
    }
    noteKBrainSubagentTurnEnded(params.conversationId);
    approvalController.abort();
    clearMcpElicitationsForConversation(params.conversationId);
    cancellation.userStop.signal.removeEventListener("abort", cancelApprovals);
    status(null);
    hookLifecycle.ensureMessageEnded();
    hookLifecycle.endTurn(round);
    hookLifecycle.endAgent();
  }
}
