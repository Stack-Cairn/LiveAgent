// "开子会话"：从一个会话开出新的子会话。新会话先只存在于本地（关系表 + 侧边栏占位行），
// 第一条消息建 K-brain 会话时才带上父会话。没发消息就切走，关系和占位行一起清掉。

import { setPendingRole } from "@liveagent/ui/lib/chat/composerRoles";
import type { SidebarConversation } from "@liveagent/ui/lib/sidebar/types";
import { useCallback, useEffect, useRef } from "react";
import { createPendingHistoryItem } from "../../../lib/chat/page/chatPageHelpers";
import {
  childConversationRelation,
  clearChildConversation,
  recordChildConversation,
} from "../../../lib/kbrain/childSessionRelations";
import { MAX_CHILD_DEPTH } from "../../../lib/kbrain/childSessions";
import { getKBrainSessionId } from "../../../lib/kbrain/mapping";

export type ChildConversationsParams = {
  /** Capability child_sessions of the connected backend (useKBrainChildSessionsSupported). */
  supported: boolean;
  /** Opens a blank conversation and returns its local ID (useConversationHistoryActions). */
  startNewConversation: (options?: { workdir?: string }) => string;
  /** Current sidebar entry for a conversation (sidebarStore.peek). */
  findConversation: (conversationId: string) => SidebarConversation | undefined;
  /**
   * Puts the pending row into the sidebar: sidebarStore.upsertLocal, skipped when the row is
   * outside the current sidebar scope (see the pending-row effect in ChatPage).
   */
  upsertPendingItem: (item: SidebarConversation) => void;
  /** Takes the pending row out again (sidebarStore.removeLocal). */
  removePendingItem: (conversationId: string) => void;
  /** Localized pending title, t("chat.pendingTitle"). */
  pendingTitle: string;
  /** Model the new conversation starts with; the user can change it before sending. */
  pendingModel?: { providerId: string; model: string };
  focusComposer?: () => void;
  /** Visible conversation; leaving an unsent child abandons it. */
  currentConversationId?: string;
  /** True while a conversation sends or runs, so leaving it mid-send keeps it. */
  isConversationBusy?: (conversationId: string) => boolean;
  /** Whether a local conversation has a K-brain session; defaults to the mapping table. */
  hasKBrainSession?: (conversationId: string) => boolean;
};

export type ChildConversations = {
  canStart: (conversation: SidebarConversation) => boolean;
  /** Opens a child of `parentId`; undefined when the parent cannot have one. */
  start: (parentId: string) => string | undefined;
  /** Drops an unsent child started here: its relation and its pending row. */
  abandon: (conversationId: string) => void;
};

const hasMappedKBrainSession = (conversationId: string) =>
  Boolean(getKBrainSessionId(conversationId)?.trim());

export function useChildConversations(params: ChildConversationsParams): ChildConversations {
  const latest = useRef(params);
  latest.current = params;
  // Only children started by this hook are abandoned; others came from K-brain.
  const startedHere = useRef(new Set<string>());
  const { supported, hasKBrainSession = hasMappedKBrainSession } = params;

  const canStart = useCallback(
    (conversation: SidebarConversation) =>
      supported &&
      conversation.isPending !== true &&
      // A child's child is the last level K-brain accepts.
      (conversation.depth ?? 0) < MAX_CHILD_DEPTH - 1 &&
      hasKBrainSession(conversation.id),
    [supported, hasKBrainSession],
  );

  const start = useCallback(
    (parentId: string) => {
      const current = latest.current;
      const parent = current.findConversation(parentId);
      if (!parent || !canStart(parent)) return undefined;
      const conversationId = current.startNewConversation({ workdir: parent.cwd });
      recordChildConversation(conversationId, parent.id);
      startedHere.current.add(conversationId);
      const now = Date.now();
      current.upsertPendingItem(
        createPendingHistoryItem({
          conversationId,
          title: current.pendingTitle,
          providerId: current.pendingModel?.providerId ?? "pending",
          model: current.pendingModel?.model ?? "pending",
          sessionId: conversationId,
          cwd: parent.cwd,
          createdAt: now,
          updatedAt: now,
          parentId: parent.id,
        }),
      );
      current.focusComposer?.();
      return conversationId;
    },
    [canStart],
  );

  const abandon = useCallback(
    (conversationId: string) => {
      if (!startedHere.current.has(conversationId)) return;
      const current = latest.current;
      // Sent at least once: the session exists (or is being created) and stays.
      if (hasKBrainSession(conversationId) || current.isConversationBusy?.(conversationId)) {
        startedHere.current.delete(conversationId);
        return;
      }
      startedHere.current.delete(conversationId);
      if (childConversationRelation(conversationId)) clearChildConversation(conversationId);
      setPendingRole(conversationId, null);
      current.removePendingItem(conversationId);
    },
    [hasKBrainSession],
  );

  const { currentConversationId } = params;
  const previousConversationId = useRef(currentConversationId);
  useEffect(() => {
    const previous = previousConversationId.current;
    previousConversationId.current = currentConversationId;
    if (previous && previous !== currentConversationId) abandon(previous);
  }, [abandon, currentConversationId]);

  return { canStart, start, abandon };
}
