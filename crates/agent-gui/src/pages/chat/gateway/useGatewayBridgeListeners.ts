import { invoke } from "@liveagent/app/shims/tauriCore";
import { type Event, listen } from "@liveagent/app/shims/tauriEvent";
import type { ClarifyMessage } from "@liveagent/ui/components/chat/clarify/clarifyTypes";
import { setPendingRole } from "@liveagent/ui/lib/chat/composerRoles";
import { normalizeConversationMentionReferences } from "@liveagent/ui/lib/chat/mentionReferences";
import { createUuid } from "@liveagent/ui/lib/shared/id";
import { useEffect, useRef } from "react";
import type { HistoryMessageRef } from "../../../lib/chat/conversation/conversationState";
import { isKBrainBackendEnabled, isTauriHost } from "../../../lib/host";
import {
  createKBrainClient,
  type RoleDraftPost,
  roleDraftConnection,
} from "../../../lib/kbrain/client";
import { publishGoalState } from "../../../lib/kbrain/goalStore";
import { getKBrainSessionId, setKBrainSessionId } from "../../../lib/kbrain/mapping";
import { SESSION_ROLE_UNAVAILABLE } from "../../../lib/kbrain/sessionRoles";
import { type ChatRuntimeControls, normalizeChatRuntimeControls } from "../../../lib/settings";
import { createTextComposerDraft } from "../composer/composerDraftText";
import { createClarifyDeltaForwarder } from "./clarifyDeltaForwarder";
import {
  type ActiveGatewayBridgeRequest,
  type GatewayBridgeRuntimeRefs,
  type GatewayChatCancelEvent,
  type GatewayChatClaimedRequest,
  type GatewayChatRequestReadyEvent,
  type GatewayClarifyTurnRequestEvent,
  type GatewayComposerActionEvent,
  gatewayComposerTurnCommand,
  normalizeGatewayCommandSafetyMode,
  normalizeGatewayExecutionMode,
  normalizeGatewayWorkdir,
} from "./gatewayBridgeTypes";
import {
  GATEWAY_CHILD_SESSIONS_UNSUPPORTED,
  GATEWAY_CHILD_SESSIONS_UNSUPPORTED_MESSAGE,
  gatewayConversationRoleProblem,
  prepareGatewayChildConversation,
  prepareGatewayConversationRole,
} from "./gatewayChildConversation";
import { runGatewayComposerAction } from "./gatewayComposerActions";
import { runGatewayHistoryAction } from "./gatewayHistoryActions";

type UseGatewayBridgeListenersParams = GatewayBridgeRuntimeRefs & {
  queueGatewayBridgeEventForRequest: (
    requestId: string,
    event: Record<string, unknown>,
    options?: { workerId?: string },
  ) => Promise<void> | void;
  shouldQueueGatewayChatRequest: (
    conversationId: string,
    queuePolicy: "auto" | "append" | "interrupt",
  ) => boolean;
  enqueueGatewayChatRequest: (
    claimed: GatewayChatClaimedRequest,
    conversationId: string,
  ) => Promise<boolean>;
  isConversationRunning: (conversationId: string) => boolean;
  /**
   * 桌面输入框正在编辑这个会话的排队项。指令轮次此时按忙拒绝：直跑会清空输入框，
   * 正在编辑的排队项就丢了；桌面输入框在编辑排队项时同样不执行指令。
   */
  isQueuedTurnEditOpen?: (conversationId: string) => boolean;
  getConversationAbortController: (conversationId: string) => AbortController | null;
  requestConversationStop: (conversationId: string) => boolean;
  requestActiveConversationStop: (conversationId: string, options: { force: boolean }) => boolean;
  consumeConversationStop: (conversationId: string, expectedVersion?: number) => boolean;
  /** 执行一次澄清补全（Web 下发模型选择，桌面端按 providerId 查表重建 runtime）。返回 assistant 全文文本。 */
  runGatewayClarifyTurn: (
    messages: ClarifyMessage[],
    selection: { providerId: string; model: string },
    runtimeControls: ChatRuntimeControls,
    onTextDelta?: (delta: string) => void,
  ) => Promise<string>;
};

type GatewayBridgeRequestRegistry = {
  activeRequests: Map<string, ActiveGatewayBridgeRequest>;
  pendingRequestIds: Set<string>;
  pendingClientRequestIds: Set<string>;
  pendingConversationIds: Set<string>;
};

type GatewayBridgeClaimResult =
  | "claimed"
  | "duplicate_request"
  | "duplicate_client_request"
  | "conversation_busy";

const GATEWAY_CHAT_RUNTIME_LEASE_MS = 15_000;
const GATEWAY_CHAT_RUNTIME_HEARTBEAT_MS = 2_500;
const GATEWAY_CHAT_RUNTIME_IDLE_POLL_MS = 1_000;
const GATEWAY_CHAT_RUNTIME_STATUS_HEARTBEAT_MS = 2_000;
const GATEWAY_CHAT_CONVERSATION_BUSY_MESSAGE =
  "Another remote gateway chat request is already running.";

const gatewayBridgeRequestRegistry = (() => {
  const root = globalThis as typeof globalThis & {
    __LIVEAGENT_GATEWAY_BRIDGE_REQUESTS__?: GatewayBridgeRequestRegistry;
  };
  root.__LIVEAGENT_GATEWAY_BRIDGE_REQUESTS__ ??= {
    activeRequests: new Map<string, ActiveGatewayBridgeRequest>(),
    pendingRequestIds: new Set<string>(),
    pendingClientRequestIds: new Set<string>(),
    pendingConversationIds: new Set<string>(),
  };
  root.__LIVEAGENT_GATEWAY_BRIDGE_REQUESTS__.pendingConversationIds ??= new Set<string>();
  return root.__LIVEAGENT_GATEWAY_BRIDGE_REQUESTS__;
})();

function asErrorMessage(error: unknown, fallback: string) {
  if (error instanceof Error && error.message.trim()) {
    return error.message;
  }
  if (typeof error === "string" && error.trim()) {
    return error;
  }
  return fallback;
}

function isConversationAlreadyRunningError(message: string) {
  return message.trim().startsWith("Conversation is already running:");
}

function normalizeQueuePolicy(value: string | null | undefined): "auto" | "append" | "interrupt" {
  switch (value?.trim()) {
    case "append":
      return "append";
    case "interrupt":
      return "interrupt";
    default:
      return "auto";
  }
}

function normalizeGatewayBaseMessageRef(value: unknown): HistoryMessageRef | undefined {
  if (!value || typeof value !== "object") {
    return undefined;
  }
  const candidate = value as {
    segmentIndex?: unknown;
    messageIndex?: unknown;
    segmentId?: unknown;
    messageId?: unknown;
    role?: unknown;
    contentHash?: unknown;
  };
  const segmentIndex =
    typeof candidate.segmentIndex === "number" && Number.isFinite(candidate.segmentIndex)
      ? Math.trunc(candidate.segmentIndex)
      : -1;
  const messageIndex =
    typeof candidate.messageIndex === "number" && Number.isFinite(candidate.messageIndex)
      ? Math.trunc(candidate.messageIndex)
      : -1;
  const segmentId = typeof candidate.segmentId === "string" ? candidate.segmentId.trim() : "";
  const messageId = typeof candidate.messageId === "string" ? candidate.messageId.trim() : "";
  const role = typeof candidate.role === "string" ? candidate.role.trim() : "";
  const contentHash = typeof candidate.contentHash === "string" ? candidate.contentHash.trim() : "";
  if (
    segmentIndex < 0 ||
    messageIndex < 0 ||
    !segmentId ||
    !messageId ||
    role !== "user" ||
    !contentHash
  ) {
    return undefined;
  }
  return {
    segmentIndex,
    messageIndex,
    segmentId,
    messageId,
    role,
    contentHash,
  };
}

export function useGatewayBridgeListeners(params: UseGatewayBridgeListenersParams) {
  const latestParamsRef = useRef(params);
  latestParamsRef.current = params;
  const workerIdRef = useRef("");
  if (!workerIdRef.current) {
    workerIdRef.current = `gateway-chat-runtime-${createUuid()}`;
  }

  useEffect(() => {
    if (isKBrainBackendEnabled() && !isTauriHost()) return;
    let disposed = false;
    const recoveryLifetime = new AbortController();
    const cancelRecoveredRuns = new Map<string, () => Promise<void>>();
    let unlistenChatRequestReady: (() => void) | null = null;
    let unlistenChatRuntimeWake: (() => void) | null = null;
    let unlistenChatCancel: (() => void) | null = null;
    let unlistenGatewayStatus: (() => void) | null = null;
    let unlistenClarifyTurnRequested: (() => void) | null = null;
    let unlistenComposerActionRequested: (() => void) | null = null;
    let drainInFlight = false;
    const workerId = workerIdRef.current;
    const heartbeatTimers = new Map<string, number>();

    const activeRuntimeRequestCount = () =>
      gatewayBridgeRequestRegistry.activeRequests.size +
      gatewayBridgeRequestRegistry.pendingRequestIds.size;

    const runtimeVisible = () =>
      typeof document === "undefined" ? true : document.visibilityState !== "hidden";

    const publishRuntimeHeartbeat = (state?: "ready" | "draining" | "busy" | "suspended") => {
      const activeRunCount = activeRuntimeRequestCount();
      const nextState = state ?? (activeRunCount > 0 ? "busy" : "ready");
      void invoke("gateway_chat_runtime_heartbeat", {
        worker_id: workerId,
        state: nextState,
        visible: runtimeVisible(),
        active_run_count: activeRunCount,
      }).catch((error) => {
        console.warn("gateway_chat_runtime_heartbeat failed", error);
      });
    };

    const setActiveGatewayBridgeRequest = (request: ActiveGatewayBridgeRequest) => {
      gatewayBridgeRequestRegistry.pendingRequestIds.delete(request.requestId);
      if (request.clientRequestId) {
        gatewayBridgeRequestRegistry.pendingClientRequestIds.delete(request.clientRequestId);
      }
      gatewayBridgeRequestRegistry.pendingConversationIds.delete(request.conversationId);
      gatewayBridgeRequestRegistry.activeRequests.set(request.requestId, request);
      publishRuntimeHeartbeat("busy");
      return request;
    };

    const clearActiveGatewayBridgeRequest = (requestId: string) => {
      gatewayBridgeRequestRegistry.activeRequests.delete(requestId.trim());
      publishRuntimeHeartbeat();
    };

    const getActiveGatewayBridgeRequestByRequestId = (requestId: string) => {
      return gatewayBridgeRequestRegistry.activeRequests.get(requestId.trim()) ?? null;
    };

    const getActiveGatewayBridgeRequestByConversationId = (conversationId: string) => {
      const targetConversationId = conversationId.trim();
      if (!targetConversationId) {
        return null;
      }

      for (const request of gatewayBridgeRequestRegistry.activeRequests.values()) {
        if (request.conversationId === targetConversationId) {
          return request;
        }
      }
      return null;
    };

    const getActiveGatewayBridgeRequestByClientRequestId = (clientRequestId: string) => {
      const targetClientRequestId = clientRequestId.trim();
      if (!targetClientRequestId) {
        return null;
      }

      for (const request of gatewayBridgeRequestRegistry.activeRequests.values()) {
        if (request.clientRequestId === targetClientRequestId) {
          return request;
        }
      }
      return null;
    };

    const claimGatewayBridgeRequest = (
      requestId: string,
      clientRequestId: string,
      conversationId: string,
    ): GatewayBridgeClaimResult => {
      const targetConversationId = conversationId.trim();
      if (
        gatewayBridgeRequestRegistry.pendingRequestIds.has(requestId) ||
        gatewayBridgeRequestRegistry.activeRequests.has(requestId)
      ) {
        return "duplicate_request";
      }
      if (
        clientRequestId &&
        (gatewayBridgeRequestRegistry.pendingClientRequestIds.has(clientRequestId) ||
          getActiveGatewayBridgeRequestByClientRequestId(clientRequestId))
      ) {
        return "duplicate_client_request";
      }
      if (
        targetConversationId &&
        (gatewayBridgeRequestRegistry.pendingConversationIds.has(targetConversationId) ||
          getActiveGatewayBridgeRequestByConversationId(targetConversationId))
      ) {
        return "conversation_busy";
      }
      gatewayBridgeRequestRegistry.pendingRequestIds.add(requestId);
      if (clientRequestId) {
        gatewayBridgeRequestRegistry.pendingClientRequestIds.add(clientRequestId);
      }
      if (targetConversationId) {
        gatewayBridgeRequestRegistry.pendingConversationIds.add(targetConversationId);
      }
      publishRuntimeHeartbeat("busy");
      return "claimed";
    };

    const releaseGatewayBridgeRequestClaim = (
      requestId: string,
      clientRequestId: string,
      conversationId: string,
      request: ActiveGatewayBridgeRequest | null,
    ) => {
      gatewayBridgeRequestRegistry.pendingRequestIds.delete(requestId);
      if (clientRequestId) {
        gatewayBridgeRequestRegistry.pendingClientRequestIds.delete(clientRequestId);
      }
      if (conversationId) {
        gatewayBridgeRequestRegistry.pendingConversationIds.delete(conversationId);
      }
      if (request) {
        clearActiveGatewayBridgeRequest(request.requestId);
      }
      publishRuntimeHeartbeat();
    };

    const stopHeartbeat = (requestId: string) => {
      const timer = heartbeatTimers.get(requestId);
      if (timer !== undefined) {
        window.clearInterval(timer);
        heartbeatTimers.delete(requestId);
      }
    };

    const startHeartbeat = (requestId: string) => {
      stopHeartbeat(requestId);
      publishRuntimeHeartbeat("busy");
      void invoke("gateway_chat_heartbeat", {
        request_id: requestId,
        worker_id: workerId,
      }).catch((error) => {
        console.warn("gateway_chat_heartbeat failed", error);
      });
      heartbeatTimers.set(
        requestId,
        window.setInterval(() => {
          void invoke("gateway_chat_heartbeat", {
            request_id: requestId,
            worker_id: workerId,
          }).catch((error) => {
            console.warn("gateway_chat_heartbeat failed", error);
          });
        }, GATEWAY_CHAT_RUNTIME_HEARTBEAT_MS),
      );
    };

    const failClaimedRequest = (
      requestId: string,
      conversationId: string,
      errorCode: string,
      message: string,
    ) => {
      void invoke("gateway_chat_fail", {
        request_id: requestId,
        conversation_id: conversationId || undefined,
        error_code: errorCode,
        message,
        terminal: true,
        worker_id: workerId,
      }).catch((error) => {
        console.warn("gateway_chat_fail failed", error);
      });
    };

    const markQueuedInGui = async (claimed: GatewayChatClaimedRequest, conversationId: string) => {
      const requestId = claimed.requestId.trim();
      if (!requestId) return false;
      const queued = await latestParamsRef.current.enqueueGatewayChatRequest(
        claimed,
        conversationId,
      );
      if (!queued) return false;
      await invoke("gateway_chat_mark_queued_in_gui", {
        request_id: requestId,
        conversation_id: conversationId,
        worker_id: workerId,
      });
      stopHeartbeat(requestId);
      return true;
    };

    const recoverRoleDraft = async (claimed: GatewayChatClaimedRequest, post: RoleDraftPost) => {
      const runId = claimed.requestId;
      const conversationId = claimed.draftConversationId;
      if (
        !conversationId ||
        !post.clientRequestId ||
        (claimed.clientRequestId && post.clientRequestId !== claimed.clientRequestId)
      ) {
        throw new Error("Stored role draft identity mismatch");
      }
      const connection = roleDraftConnection(post);
      const client = createKBrainClient(connection);
      const signal = recoveryLifetime.signal;
      const verifyLease = () =>
        invoke<void>("gateway_chat_heartbeat", {
          request_id: runId,
          worker_id: workerId,
          require_current_lease: true,
        });
      const receipt = await client.reconcileRoleDraftPost(post, verifyLease, signal);
      await verifyLease();
      setKBrainSessionId(conversationId, post.sessionId, connection.baseUrl);
      // Keep the durable command claimable on renderer loss until the terminal checkpoint exists.
      await invoke("gateway_chat_mark_local_started", {
        request_id: runId,
        conversation_id: conversationId,
      });
      cancelRecoveredRuns.set(runId, () => client.cancelRun(post.sessionId, receipt.run_id));
      const end = new AbortController();
      const terminal: { state?: "completed" | "failed" | "cancelled"; error?: string } = {};
      try {
        await client.subscribe(
          post.sessionId,
          receipt.accepted_seq,
          {
            onEvent(event) {
              if (event.run_id !== receipt.run_id) return;
              if (event.type === "run.completed") terminal.state = "completed";
              if (event.type === "run.cancelled") terminal.state = "cancelled";
              if (event.type === "run.failed") {
                terminal.state = "failed";
                terminal.error = (event.payload as { error?: string } | null)?.error;
              }
              if (terminal.state) end.abort();
            },
          },
          AbortSignal.any([signal, end.signal]),
        );
      } catch (error) {
        if (!terminal.state) throw error;
      } finally {
        cancelRecoveredRuns.delete(runId);
      }
      if (!terminal.state || signal.aborted) return;
      await verifyLease();
      const checkpoint = await invoke<{ durablyPersisted: boolean }>(
        "gateway_commit_chat_checkpoint",
        {
          input: {
            runId,
            conversationId,
            entriesJson: "[]",
            revision: 1,
            kind: "terminal",
            state: terminal.state,
            errorCode: terminal.state === "failed" ? "provider_error" : "",
            errorMessage: terminal.error ?? "",
            contentComplete: false,
            historyRequired: true,
          },
        },
      );
      if (checkpoint.durablyPersisted) {
        await invoke("gateway_chat_complete", {
          request_id: runId,
          conversation_id: conversationId,
          worker_id: workerId,
        });
      }
    };

    const handleGatewayChatRequest = async (claimed: GatewayChatClaimedRequest) => {
      const payload = claimed.request;
      const requestId = payload.requestId.trim();
      const clientRequestId = payload.clientRequestId?.trim() ?? "";
      const message = payload.message.trim();
      const uploadedFiles = Array.isArray(payload.uploadedFiles) ? payload.uploadedFiles : [];
      const targetConversationId = payload.conversationId.trim();
      const queuePolicy = normalizeQueuePolicy(payload.queuePolicy);
      let resolvedConversationId = targetConversationId;
      let gatewayBridgeRequest: ActiveGatewayBridgeRequest | null = null;
      let claimedRequest = false;
      const pickedRoleDraft = Boolean(payload.roleId?.trim() && !targetConversationId);
      let started = false;

      if (!requestId) {
        return;
      }
      startHeartbeat(requestId);
      if (!message && uploadedFiles.length === 0) {
        failClaimedRequest(
          requestId,
          targetConversationId,
          "empty_remote_message",
          "Remote chat message cannot be empty.",
        );
        stopHeartbeat(requestId);
        return;
      }
      const composerCommand = gatewayComposerTurnCommand(payload);
      if (composerCommand === null) {
        failClaimedRequest(
          requestId,
          targetConversationId,
          "invalid_chat_command",
          "Remote composer command is invalid.",
        );
        stopHeartbeat(requestId);
        return;
      }
      // 指令轮次（/goal、提示词指令）不进等待队列，与桌面输入框一致：会话在跑或
      // 正在编辑排队项就按忙拒绝，空闲时即使队列里还有项也立即执行。
      const rejectBusyCommand = () =>
        failClaimedRequest(
          requestId,
          targetConversationId,
          "conversation_busy",
          GATEWAY_CHAT_CONVERSATION_BUSY_MESSAGE,
        );
      const claimResult = claimGatewayBridgeRequest(
        requestId,
        clientRequestId,
        targetConversationId,
      );
      if (claimResult !== "claimed") {
        if (claimResult === "conversation_busy" && composerCommand) {
          rejectBusyCommand();
          stopHeartbeat(requestId);
          return;
        }
        if (claimResult === "conversation_busy") {
          if (targetConversationId) {
            try {
              if (await markQueuedInGui(claimed, targetConversationId)) {
                return;
              }
            } catch (error) {
              console.warn("queue remote gateway chat request failed", error);
            }
          }
        }
        void invoke("gateway_chat_release_lease", {
          request_id: requestId,
          worker_id: workerId,
        }).catch((error) => {
          console.warn("gateway_chat_release_lease failed", error);
        });
        stopHeartbeat(requestId);
        return;
      }
      claimedRequest = true;

      try {
        const duplicateRequest =
          getActiveGatewayBridgeRequestByRequestId(requestId) ||
          (clientRequestId
            ? getActiveGatewayBridgeRequestByClientRequestId(clientRequestId)
            : null);
        if (duplicateRequest) {
          void invoke("gateway_chat_release_lease", {
            request_id: requestId,
            worker_id: workerId,
          }).catch((error) => {
            console.warn("gateway_chat_release_lease failed", error);
          });
          return;
        }
        if (pickedRoleDraft && claimed.rolePost) {
          try {
            await recoverRoleDraft(claimed, JSON.parse(claimed.rolePost) as RoleDraftPost);
          } catch (error) {
            const refusal = error as {
              roleDraftRefused?: boolean;
              errorCode?: string;
              status?: number;
            } | null;
            if (refusal?.roleDraftRefused) {
              // The busy conflict is the only 409 the client marks as a definitive refusal.
              const code =
                refusal.errorCode === SESSION_ROLE_UNAVAILABLE
                  ? SESSION_ROLE_UNAVAILABLE
                  : refusal.status === 409
                    ? "conversation_busy"
                    : "desktop_runtime_rejected";
              failClaimedRequest(requestId, "", code, asErrorMessage(error, "Role draft rejected"));
            }
            // A transport failure or unavailable backend leaves the saved command for the next claim.
          }
          return;
        }
        const baseMessageRef =
          payload.rebased === true
            ? normalizeGatewayBaseMessageRef(payload.baseMessageRef)
            : undefined;
        if (payload.rebased === true && !baseMessageRef) {
          const message = "Remote edit_resend command is missing base_message_ref.";
          failClaimedRequest(requestId, targetConversationId, "invalid_chat_command", message);
          return;
        }
        const editResendBaseMessageRef = baseMessageRef;

        if (targetConversationId && payload.rebased !== true) {
          const running = Boolean(
            latestParamsRef.current.isConversationRunning(targetConversationId) ||
              latestParamsRef.current.getConversationAbortController(targetConversationId),
          );
          const editOpen =
            latestParamsRef.current.isQueuedTurnEditOpen?.(targetConversationId) === true;
          if (composerCommand && editOpen) {
            rejectBusyCommand();
            return;
          }
          if (composerCommand && running) {
            rejectBusyCommand();
            return;
          }
          if (
            !composerCommand &&
            (running ||
              latestParamsRef.current.shouldQueueGatewayChatRequest(
                targetConversationId,
                queuePolicy,
              ))
          ) {
            await markQueuedInGui(claimed, targetConversationId);
            return;
          }
        }

        resolvedConversationId =
          await latestParamsRef.current.ensureGatewayBridgeConversationReadyRef.current(
            targetConversationId,
            {
              rebased: payload.rebased === true,
              ...(pickedRoleDraft ? { draftConversationId: claimed.draftConversationId } : {}),
            },
          );

        const runningRequest =
          getActiveGatewayBridgeRequestByConversationId(resolvedConversationId) ||
          (clientRequestId
            ? getActiveGatewayBridgeRequestByClientRequestId(clientRequestId)
            : null);
        const resolvedRunning = Boolean(
          runningRequest ||
            latestParamsRef.current.isConversationRunning(resolvedConversationId) ||
            latestParamsRef.current.getConversationAbortController(resolvedConversationId),
        );
        if (
          composerCommand &&
          (resolvedRunning ||
            latestParamsRef.current.isQueuedTurnEditOpen?.(resolvedConversationId) === true)
        ) {
          rejectBusyCommand();
          return;
        }
        if (
          !composerCommand &&
          (resolvedRunning ||
            latestParamsRef.current.shouldQueueGatewayChatRequest(
              resolvedConversationId,
              queuePolicy,
            ))
        ) {
          if (pickedRoleDraft) {
            // There is no bound conversation whose queue can own this pick.
            rejectBusyCommand();
            return;
          }
          await markQueuedInGui(claimed, runningRequest?.conversationId || resolvedConversationId);
          return;
        }

        gatewayBridgeRequest = setActiveGatewayBridgeRequest({
          requestId,
          conversationId: resolvedConversationId,
          clientRequestId: clientRequestId || undefined,
          workerId,
          startedAt: Date.now(),
          selectedModelOverride: payload.selectedModel,
          runtimeControlsOverride:
            payload.runtimeControls || composerCommand?.kind === "plan"
              ? normalizeChatRuntimeControls({
                  ...payload.runtimeControls,
                  ...(composerCommand?.kind === "plan" ? { planModeEnabled: true } : {}),
                })
              : undefined,
          executionModeOverride: normalizeGatewayExecutionMode(payload.executionMode),
          workdirOverride: normalizeGatewayWorkdir(payload.workdir),
          commandSafetyModeOverride: normalizeGatewayCommandSafetyMode(payload.commandSafetyMode),
        });
        const child = await prepareGatewayChildConversation(
          resolvedConversationId,
          payload.parentConversationId,
        );
        if (child === "unsupported") {
          failClaimedRequest(
            requestId,
            resolvedConversationId,
            GATEWAY_CHILD_SESSIONS_UNSUPPORTED,
            GATEWAY_CHILD_SESSIONS_UNSUPPORTED_MESSAGE,
          );
          return;
        }
        prepareGatewayConversationRole(resolvedConversationId, payload.roleId);
        // A picked role that cannot be used refuses the request unsent (never sent without it).
        const roleProblem = await gatewayConversationRoleProblem(
          resolvedConversationId,
          payload.roleId,
        );
        if (roleProblem) {
          failClaimedRequest(
            requestId,
            resolvedConversationId,
            SESSION_ROLE_UNAVAILABLE,
            roleProblem,
          );
          return;
        }
        const markRuntimeStarted = async () => {
          started = true;
          await invoke("gateway_chat_mark_started", {
            request_id: requestId,
            conversation_id: resolvedConversationId,
            worker_id: workerId,
          });
        };
        const accepted = await latestParamsRef.current.sendActionRef.current({
          textOverride: message,
          composerDraftOverride: createTextComposerDraft(
            message,
            normalizeConversationMentionReferences(
              payload.referencedConversations,
              resolvedConversationId,
            ),
            payload.referencedRoles,
          ),
          uploadedFilesOverride: uploadedFiles,
          conversationIdOverride: resolvedConversationId,
          executionModeOverride: gatewayBridgeRequest.executionModeOverride,
          workdirOverride: gatewayBridgeRequest.workdirOverride,
          commandSafetyModeOverride: gatewayBridgeRequest.commandSafetyModeOverride,
          runtimeControlsOverride: gatewayBridgeRequest.runtimeControlsOverride,
          ...(composerCommand ? { composerCommand } : {}),
          gatewayBridgeRequestOverride: gatewayBridgeRequest,
          editResendBaseMessageRef,
          ...(pickedRoleDraft
            ? { afterRunAccepted: markRuntimeStarted }
            : {
                beforeRuntimeStart: markRuntimeStarted,
                afterInitialHistoryPersist: markRuntimeStarted,
              }),
        });
        if (!accepted || (pickedRoleDraft && !started)) {
          // Report the send path's own reason (model/provider config and the
          // like); the generic text is only for refusals that gave none.
          if (gatewayBridgeRequest.awaitingRoleReceipt) return;
          const rejection = gatewayBridgeRequest.rejection;
          failClaimedRequest(
            requestId,
            resolvedConversationId,
            rejection?.errorCode || "desktop_runtime_rejected",
            rejection?.message || "Desktop app rejected the remote gateway chat request.",
          );
          return;
        }
        await invoke("gateway_chat_complete", {
          request_id: requestId,
          conversation_id: resolvedConversationId,
          worker_id: workerId,
        });
      } catch (error) {
        if (gatewayBridgeRequest?.awaitingRoleReceipt) return;
        const rawMessage = asErrorMessage(
          error,
          "Failed to execute the remote gateway chat request.",
        );
        const conversationBusy = isConversationAlreadyRunningError(rawMessage);
        const message = conversationBusy ? GATEWAY_CHAT_CONVERSATION_BUSY_MESSAGE : rawMessage;
        failClaimedRequest(
          requestId,
          resolvedConversationId ||
            targetConversationId ||
            latestParamsRef.current.currentConversationIdRef.current,
          conversationBusy ? "conversation_busy" : "desktop_runtime_error",
          message,
        );
      } finally {
        if (pickedRoleDraft && !started && gatewayBridgeRequest) {
          setPendingRole(resolvedConversationId, null);
        }
        stopHeartbeat(requestId);
        if (claimedRequest) {
          releaseGatewayBridgeRequestClaim(
            requestId,
            clientRequestId,
            resolvedConversationId || targetConversationId,
            gatewayBridgeRequest,
          );
        }
      }
    };

    const drainGatewayChatInbox = async () => {
      if (drainInFlight || disposed) {
        return;
      }
      drainInFlight = true;
      publishRuntimeHeartbeat("draining");
      try {
        for (;;) {
          if (disposed) {
            return;
          }
          const claimed = await invoke<GatewayChatClaimedRequest | null>(
            "gateway_chat_claim_next",
            {
              worker_id: workerId,
              lease_ms: GATEWAY_CHAT_RUNTIME_LEASE_MS,
            },
          );
          if (!claimed || disposed) {
            return;
          }
          void handleGatewayChatRequest(claimed);
        }
      } catch (error) {
        console.warn("gateway_chat_claim_next failed", error);
      } finally {
        drainInFlight = false;
        publishRuntimeHeartbeat();
      }
    };

    const handleRuntimeWake = () => {
      publishRuntimeHeartbeat("draining");
      void drainGatewayChatInbox();
    };

    const nudgeGatewayConnection = (reason: string, forceReconnect = false) => {
      void invoke("gateway_nudge_connection", {
        reason,
        force_reconnect: forceReconnect,
      }).catch((error) => {
        console.warn("gateway_nudge_connection failed", error);
      });
    };

    const handleNetworkOnline = () => {
      // Not forced: browsers fire spurious `online` events (VPN toggle,
      // interface re-priority) while the WebSocket stream is healthy and possibly
      // mid-run — force-aborting the runner would discard every queued
      // outbound envelope. If the network really dropped, the offline/stale-
      // heartbeat check inside the nudge (or the transport keepalive)
      // restarts the runner anyway.
      nudgeGatewayConnection("network_online");
      handleRuntimeWake();
    };

    const handleLifecycleWake = () => {
      nudgeGatewayConnection("webview_wake");
      handleRuntimeWake();
    };

    const handleVisibilityWake = () => {
      if (document.visibilityState === "hidden") {
        return;
      }
      handleLifecycleWake();
    };

    void listen<GatewayChatRequestReadyEvent>("gateway:chat-request-ready", handleRuntimeWake).then(
      (dispose) => {
        if (disposed) {
          dispose();
          return;
        }
        unlistenChatRequestReady = dispose;
        publishRuntimeHeartbeat("ready");
        void drainGatewayChatInbox();
      },
    );

    void listen<Record<string, unknown>>("gateway:chat-runtime-wake", handleRuntimeWake).then(
      (dispose) => {
        if (disposed) {
          dispose();
          return;
        }
        unlistenChatRuntimeWake = dispose;
      },
    );

    // Listener registration is asynchronous. Drain immediately as well so a
    // request queued during startup/remount cannot wait for the listen promise.
    publishRuntimeHeartbeat("draining");
    void drainGatewayChatInbox();

    const idlePollId = window.setInterval(() => {
      publishRuntimeHeartbeat();
      void drainGatewayChatInbox();
    }, GATEWAY_CHAT_RUNTIME_IDLE_POLL_MS);

    const runtimeHeartbeatId = window.setInterval(() => {
      publishRuntimeHeartbeat();
    }, GATEWAY_CHAT_RUNTIME_STATUS_HEARTBEAT_MS);

    window.addEventListener("online", handleNetworkOnline);
    window.addEventListener("focus", handleLifecycleWake);
    window.addEventListener("pageshow", handleLifecycleWake);
    document.addEventListener("visibilitychange", handleVisibilityWake);
    document.addEventListener("resume", handleLifecycleWake);

    void listen<Record<string, unknown>>("gateway:status", (event) => {
      if (event.payload?.online === true) {
        handleRuntimeWake();
      }
    }).then((dispose) => {
      if (disposed) {
        dispose();
        return;
      }
      unlistenGatewayStatus = dispose;
    });

    void listen<GatewayChatCancelEvent>("gateway:chat-cancel", (event) => {
      const requestId = event.payload.requestId.trim();
      const cancelRecovered = cancelRecoveredRuns.get(requestId);
      if (cancelRecovered) {
        void cancelRecovered().catch((error) =>
          console.warn("Cancel recovered role run failed", error),
        );
        return;
      }
      const explicitConversationId = event.payload.conversationId.trim();
      const activeRequest = getActiveGatewayBridgeRequestByRequestId(requestId);
      const conversationId = activeRequest?.conversationId ?? explicitConversationId;
      if (!conversationId) {
        return;
      }
      latestParamsRef.current.requestConversationStop(conversationId);
      const handled = latestParamsRef.current.requestActiveConversationStop(conversationId, {
        force: false,
      });
      const controller = latestParamsRef.current.getConversationAbortController(conversationId);
      controller?.abort();
      // A cancel that found nothing to stop (no bridge request in flight, no
      // handler, no controller, not running) must not leave the persistent
      // stop intent behind — it would silently swallow the next send().
      if (
        !activeRequest &&
        !handled &&
        !controller &&
        !latestParamsRef.current.isConversationRunning(conversationId)
      ) {
        latestParamsRef.current.consumeConversationStop(conversationId);
      }
    }).then((dispose) => {
      if (disposed) {
        dispose();
        return;
      }
      unlistenChatCancel = dispose;
    });

    const handleClarifyTurnRequested = async (event: Event<GatewayClarifyTurnRequestEvent>) => {
      const { requestId } = event.payload;
      let finalText: string | undefined;
      let errorCode: string | undefined;
      let errorMessage: string | undefined;
      try {
        let messages: ClarifyMessage[];
        try {
          messages = JSON.parse(event.payload.messagesJson) as ClarifyMessage[];
        } catch {
          messages = [{ role: "user", content: event.payload.messagesJson }];
        }
        const runtimeControls = event.payload.runtimeControlsJson
          ? (JSON.parse(event.payload.runtimeControlsJson) as Partial<ChatRuntimeControls>)
          : undefined;
        finalText = await latestParamsRef.current.runGatewayClarifyTurn(
          messages,
          { providerId: event.payload.providerId, model: event.payload.model },
          normalizeChatRuntimeControls(runtimeControls),
          createClarifyDeltaForwarder(
            (text) => invoke<unknown>("gateway_clarify_delta", { input: { requestId, text } }),
            (error) => console.warn("gateway_clarify_delta failed", error),
          ),
        );
      } catch (error) {
        errorCode = "execution_error";
        errorMessage = error instanceof Error ? error.message : String(error);
      } finally {
        await invoke<unknown>("gateway_clarify_respond", {
          input: {
            requestId,
            finalText: finalText || undefined,
            errorCode,
            errorMessage,
          },
        }).catch((error: unknown) => {
          console.warn("gateway_clarify_respond failed", error);
        });
      }
    };

    void listen<GatewayClarifyTurnRequestEvent>(
      "gateway:clarify-turn-requested",
      handleClarifyTurnRequested,
    ).then((dispose) => {
      if (disposed) {
        dispose();
        return;
      }
      unlistenClarifyTurnRequested = dispose;
    });

    // WebUI 指令和历史读取复用桌面的 K-brain 会话映射，执行后经
    // gateway_composer_action_respond 把结果交回 Rust（Rust 侧有超时兜底）。
    const composerActionClient = isKBrainBackendEnabled() ? createKBrainClient() : undefined;
    const handleComposerActionRequested = async (event: Event<GatewayComposerActionEvent>) => {
      const { requestId } = event.payload;
      let result: unknown;
      let errorMessage: string | undefined;
      try {
        result =
          event.payload.kind === "history"
            ? await runGatewayHistoryAction(event.payload)
            : await runGatewayComposerAction(event.payload, {
                client: composerActionClient,
                getKBrainSessionId: (conversationId) => getKBrainSessionId(conversationId),
                onGoalState: publishGoalState,
              });
      } catch (error) {
        errorMessage = asErrorMessage(error, "Composer command failed.");
      }
      await invoke<unknown>("gateway_composer_action_respond", {
        input: { requestId, result, errorMessage },
      }).catch((error: unknown) => {
        console.warn("gateway_composer_action_respond failed", error);
      });
    };

    void listen<GatewayComposerActionEvent>(
      "gateway:composer-action-requested",
      handleComposerActionRequested,
    ).then((dispose) => {
      if (disposed) {
        dispose();
        return;
      }
      unlistenComposerActionRequested = dispose;
    });

    return () => {
      disposed = true;
      recoveryLifetime.abort();
      window.clearInterval(idlePollId);
      window.clearInterval(runtimeHeartbeatId);
      window.removeEventListener("online", handleNetworkOnline);
      window.removeEventListener("focus", handleLifecycleWake);
      window.removeEventListener("pageshow", handleLifecycleWake);
      document.removeEventListener("visibilitychange", handleVisibilityWake);
      document.removeEventListener("resume", handleLifecycleWake);
      publishRuntimeHeartbeat("suspended");
      for (const requestId of heartbeatTimers.keys()) {
        stopHeartbeat(requestId);
      }
      unlistenChatRequestReady?.();
      unlistenChatRuntimeWake?.();
      unlistenChatCancel?.();
      unlistenGatewayStatus?.();
      unlistenClarifyTurnRequested?.();
      unlistenComposerActionRequested?.();
    };
  }, []);
}
