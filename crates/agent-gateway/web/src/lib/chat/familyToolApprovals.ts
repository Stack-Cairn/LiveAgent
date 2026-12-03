import {
  pendingToolApprovalFromToolCall,
  type RemoteToolApprovalItem,
  type ToolApprovalAnswerOptions,
  type ToolApprovalDecision,
} from "@liveagent/ui/lib/chat/toolApprovalArgs";
import type { SidebarConversation } from "@liveagent/ui/lib/sidebar/types";
import { submitToolApprovalDecision } from "./toolApprovalBridge";
import type { TranscriptSnapshot } from "./transcript/transcriptStore";

export function collectConversationApprovals(
  snapshot: TranscriptSnapshot,
  sourceConversationId: string,
  rootId: string,
  summary?: SidebarConversation,
  rootWorkdir?: string,
) {
  const pending: (RemoteToolApprovalItem & {
    sourceConversationId: string;
    sourceConversationTitle?: string;
    sourceWorkdir?: string;
  })[] = [];
  if (!snapshot.activeTurnKey || !snapshot.activeRun || snapshot.activeRun.state === "cancelling") {
    return pending;
  }
  for (let i = Math.max(0, snapshot.liveStartIndex); i < snapshot.rows.length; i++) {
    const row = snapshot.rows[i];
    if (row.kind !== "assistant" || row.turnKey !== snapshot.activeTurnKey) continue;
    for (const round of row.rounds) {
      for (const block of round.blocks) {
        if (block.kind !== "tool" || block.item.toolResult) continue;
        const item = pendingToolApprovalFromToolCall(block.item.toolCall);
        if (item) {
          pending.push({
            ...item,
            sourceConversationId,
            sourceConversationTitle:
              sourceConversationId === rootId
                ? undefined
                : summary?.title.trim() || sourceConversationId,
            sourceWorkdir: sourceConversationId === rootId ? rootWorkdir : summary?.cwd,
          });
        }
      }
    }
  }
  return pending;
}

export function answerFamilyApproval(
  item: { toolCallId: string; approvalId?: string; sourceConversationId?: string },
  decision: ToolApprovalDecision,
  rootId: string,
  options?: ToolApprovalAnswerOptions,
) {
  return submitToolApprovalDecision(
    item.toolCallId,
    decision,
    item.sourceConversationId ?? rootId,
    item.approvalId ? { ...options, approvalId: item.approvalId } : options,
  );
}
