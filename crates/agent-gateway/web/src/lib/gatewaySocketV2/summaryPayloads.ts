// History summary and chat queue payloads moved out of adapters.ts (file-size budget). Same
// bigint rule as adapters.ts: 64-bit integers leave this file as numbers.
import type {
  ChatQueueEvent,
  ConversationSummary,
  HistoryShareStatus,
} from "@/lib/proto/gen/proto/v2/gateway_pb";

type J = Record<string, unknown>;

function num(value: number | bigint | undefined): number {
  return Number(value ?? 0);
}

// 对应 websocketConversationSummaryPayload：protojson UseProtoNames+EmitUnpopulated（全字段恒出现），
// 64 位数字转 number。
export function conversationSummaryPayload(conversation: ConversationSummary): J {
  return {
    id: conversation.id,
    title: conversation.title,
    created_at: num(conversation.createdAt),
    updated_at: num(conversation.updatedAt),
    message_count: conversation.messageCount,
    provider_id: conversation.providerId,
    model: conversation.model,
    session_id: conversation.sessionId,
    cwd: conversation.cwd,
    is_pinned: conversation.isPinned,
    pinned_at: num(conversation.pinnedAt),
    is_shared: conversation.isShared,
    selected_model_json: conversation.selectedModelJson,
    parent_id: conversation.parentId,
    origin: conversation.origin,
    depth: conversation.depth,
    pending_child_reports: conversation.pendingChildReports.map((report) => ({
      session_id: report.sessionId,
      title: report.title,
      state: report.state,
    })),
    child_reports_held: conversation.childReportsHeld,
    role_json: conversation.roleJson,
  };
}

export function historyShareStatusPayload(share: HistoryShareStatus): J {
  return {
    conversation_id: share.conversationId,
    enabled: share.enabled,
    token: share.token,
    created_at: num(share.createdAt),
    updated_at: num(share.updatedAt),
    redact_tool_content: share.redactToolContent,
  };
}

export function chatQueueEventPayload(event: ChatQueueEvent): J {
  return {
    conversation_id: event.conversationId.trim(),
    snapshot_json: event.snapshotJson.trim(),
    revision: num(event.revision),
  };
}
