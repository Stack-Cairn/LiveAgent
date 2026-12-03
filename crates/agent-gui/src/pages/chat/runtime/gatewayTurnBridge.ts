import { invoke } from "@liveagent/app/shims/tauriCore";
import { createGatewayBridgeEventController } from "../../../lib/chat/conversation/run";
import { isDefinitiveRoleDraftRefusal } from "../../../lib/kbrain/client";
import { SESSION_ROLE_UNAVAILABLE } from "../../../lib/kbrain/sessionRoles";
import type { ActiveGatewayBridgeRequest } from "../gateway/gatewayBridgeTypes";
import { createLocalGatewayChatRunId } from "../gateway/gatewayRuntimeStatusModel";

type EventControllerOptions = Parameters<typeof createGatewayBridgeEventController>[0];

type GatewayTurnBridgeOptions = Pick<
  EventControllerOptions,
  "conversationId" | "sendEvent" | "flushEvents" | "resolveErrorConversationId" | "afterRunAccepted"
> & {
  request: ActiveGatewayBridgeRequest | null;
  hasRemoteGatewayTarget: boolean;
};

export function createGatewayTurnBridge({
  conversationId,
  request,
  hasRemoteGatewayTarget,
  afterRunAccepted,
  ...eventOptions
}: GatewayTurnBridgeOptions) {
  const mirrorsLocalRunToGateway = !request && hasRemoteGatewayTarget;
  const requestId = request?.requestId ?? createLocalGatewayChatRunId(conversationId);
  const workerId = request?.workerId ?? (mirrorsLocalRunToGateway ? "gui-live" : undefined);
  const lease = { request_id: requestId, worker_id: workerId, require_current_lease: true };
  const events = createGatewayBridgeEventController({
    ...eventOptions,
    conversationId,
    requestId,
    workerId,
    enabled: Boolean(request) || hasRemoteGatewayTarget,
    persistRoleDraftPost:
      afterRunAccepted && request
        ? async (post) => {
            request.awaitingRoleReceipt = true;
            await invoke("gateway_chat_heartbeat", { ...lease, role_post: JSON.stringify(post) });
          }
        : undefined,
    verifyRunLease: afterRunAccepted
      ? () => invoke<void>("gateway_chat_heartbeat", { ...lease })
      : undefined,
    afterRunAccepted: afterRunAccepted
      ? async () => {
          if (request) request.awaitingRoleReceipt = false;
          await afterRunAccepted();
        }
      : undefined,
    // Preserve the first error reported to the bridge listener.
    onError: (message) => {
      if (request && !request.rejection)
        request.rejection = { errorCode: "desktop_runtime_rejected", message };
    },
  });

  let localGatewayRunStarted = false;
  async function markLocalGatewayRunStarted() {
    if (!mirrorsLocalRunToGateway || localGatewayRunStarted) return;
    await invoke("gateway_chat_mark_local_started", {
      request_id: requestId,
      conversation_id: conversationId,
    });
    localGatewayRunStarted = true;
  }

  let remoteGatewayCancelRequested = false;
  function requestCancellation(gatewayRunStarted: boolean) {
    if ((afterRunAccepted && !gatewayRunStarted) || remoteGatewayCancelRequested) return;
    remoteGatewayCancelRequested = true;
    const command = request ? "gateway_chat_cancel_request" : "gateway_chat_mark_local_cancelled";
    if (!request && !mirrorsLocalRunToGateway) return;
    const payload = { request_id: requestId, conversation_id: conversationId };
    void invoke(
      command,
      request ? { ...payload, worker_id: workerId ?? "gui-live" } : payload,
    ).catch((error) => {
      console.warn(`${command} failed`, error);
    });
  }

  function cancelBeforeStart() {
    if (!request) return;
    if (afterRunAccepted) request.rejection = { errorCode: "cancelled", message: "Cancelled" };
    else requestCancellation(false);
  }

  function rejectUnacceptedRoleDraft(error: unknown, aborted: boolean, message: string) {
    if (!request || !afterRunAccepted) return false;
    if (request.awaitingRoleReceipt && isDefinitiveRoleDraftRefusal(error)) {
      request.awaitingRoleReceipt = false;
    }
    request.rejection = {
      errorCode:
        error instanceof Error && "code" in error && error.code === SESSION_ROLE_UNAVAILABLE
          ? SESSION_ROLE_UNAVAILABLE
          : aborted
            ? "cancelled"
            : "desktop_runtime_rejected",
      message,
    };
    return true;
  }

  return {
    requestId,
    workerId,
    events,
    mirrorsLocalRunToGateway,
    markLocalGatewayRunStarted,
    requestCancellation,
    cancelBeforeStart,
    rejectUnacceptedRoleDraft,
  };
}
