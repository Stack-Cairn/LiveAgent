// ChatPage 的“开子会话”接线：读能力位，调 useChildConversations，给侧边栏和“/child”
// 提供入口；侧边栏连同子会话一起删除时，用 stopForDelete 先停掉运行中的子会话。
// 模型开的子会话由 K-brain 启动运行，useFollowActiveRuns 把它们挂到本地显示。

import { conversationMatchesScope } from "@liveagent/ui/lib/sidebar/scope";
import type { SidebarStore } from "@liveagent/ui/lib/sidebar/store";
import type { SidebarConversation, SidebarScope } from "@liveagent/ui/lib/sidebar/types";
import { useCallback, useRef } from "react";
import { useKBrainChildSessionsSupported } from "../../../lib/kbrain/childSessions";
import type { SelectedModel } from "../../../lib/settings";
import {
  type FollowActiveRunsParams,
  useFollowActiveRuns,
} from "../childSessions/useFollowActiveRuns";
import { useChildConversations } from "./useChildConversations";

const STOP_WAIT_MS = 5_000;
const STOP_POLL_MS = 100;

export type ChatPageChildConversationsParams = {
  sidebarStore: SidebarStore;
  sidebarScope: SidebarScope;
  /** Localized t("chat.pendingTitle"). */
  pendingTitle: string;
  selectedModel: SelectedModel | undefined;
  startNewConversation: (options?: { workdir?: string }) => string;
  currentConversationId: string;
  /** Sidebar entry of the current conversation; re-evaluates /child when it changes. */
  currentConversation: SidebarConversation | undefined;
  isConversationBusy: (conversationId: string) => boolean;
  focusComposer: () => void;
  /** useChatTurnQueue's stop: stop intent, queue cancel and abort. */
  stopConversation: (conversationId: string) => boolean;
  isConversationRunning: (conversationId: string) => boolean;
  /** Following K-brain runs (a child session's task, a run kept across a restart). */
  followRuns: Omit<FollowActiveRunsParams, "isRunning">;
};

export function useChatPageChildConversations(params: ChatPageChildConversationsParams) {
  const latest = useRef(params);
  latest.current = params;
  const { sidebarStore, currentConversation } = params;
  useFollowActiveRuns({ ...params.followRuns, isRunning: params.isConversationRunning });
  const supported = useKBrainChildSessionsSupported();
  const children = useChildConversations({
    supported,
    startNewConversation: params.startNewConversation,
    findConversation: sidebarStore.peek,
    upsertPendingItem: (item) => {
      // Same rule as the page's pending row: never force a row into another workspace's list.
      if (conversationMatchesScope(item, latest.current.sidebarScope)) {
        sidebarStore.upsertLocal(item);
      }
    },
    removePendingItem: sidebarStore.removeLocal,
    pendingTitle: params.pendingTitle,
    pendingModel: params.selectedModel
      ? { providerId: params.selectedModel.customProviderId, model: params.selectedModel.model }
      : undefined,
    focusComposer: params.focusComposer,
    currentConversationId: params.currentConversationId,
    isConversationBusy: params.isConversationBusy,
  });
  const { canStart, start } = children;

  const startChild = useCallback((parentId: string) => void start(parentId), [start]);

  /** The /child callback for a conversation, or undefined when it cannot have children. */
  const startChildFor = useCallback(
    (conversationId: string) => {
      const conversation = sidebarStore.peek(conversationId);
      return conversation && canStart(conversation) ? () => void start(conversationId) : undefined;
    },
    [canStart, sidebarStore, start],
  );

  /** Stops a run and waits until neither the page nor the sidebar sees it running. */
  const stopForDelete = useCallback(
    async (conversationId: string) => {
      latest.current.stopConversation(conversationId);
      const deadline = Date.now() + STOP_WAIT_MS;
      while (Date.now() < deadline) {
        const running =
          latest.current.isConversationRunning(conversationId) ||
          sidebarStore.getSnapshot().runningConversationIds.has(conversationId);
        if (!running) return true;
        await new Promise((resolve) => setTimeout(resolve, STOP_POLL_MS));
      }
      return false;
    },
    [sidebarStore],
  );

  return {
    canStartChild: canStart,
    startChild,
    startChildFor,
    /** Changes when /child becomes available or unavailable for the current conversation. */
    currentCanStartChild: Boolean(currentConversation && canStart(currentConversation)),
    stopForDelete,
  };
}
