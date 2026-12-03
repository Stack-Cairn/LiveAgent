// 当前会话在发送或运行中、侧栏还没有它的行时，补一条占位行。从 ChatPage.tsx 原样挪出；
// 唯一的新增是子会话的占位行带上父会话（childConversationRelation）。

import { conversationMatchesScope } from "@liveagent/ui/lib/sidebar/scope";
import type { SidebarStore } from "@liveagent/ui/lib/sidebar/store";
import type { SidebarConversation, SidebarScope } from "@liveagent/ui/lib/sidebar/types";
import { type MutableRefObject, useEffect } from "react";
import {
  buildRequestContext,
  type ConversationViewState,
} from "../../../lib/chat/conversation/conversationState";
import {
  buildFallbackConversationTitle,
  createPendingHistoryItem,
  getFirstUserMessageText,
} from "../../../lib/chat/page/chatPageHelpers";
import { childConversationRelation } from "../../../lib/kbrain/childSessionRelations";
import type { SelectedModel } from "../../../lib/settings";
import type { ConversationRuntimeEntry } from "../runtime/chatPageRuntime";

export type CurrentPendingHistoryItemParams = {
  conversationState: ConversationViewState;
  currentConversationCreatedAt: number;
  currentConversationId: string;
  currentConversationSessionId: string;
  historyItems: readonly SidebarConversation[];
  isConversationRunning: (conversationId: string) => boolean;
  isSending: boolean;
  activeSelectedModel: SelectedModel | undefined;
  displayedConversationWorkdir: string;
  sidebarScope: SidebarScope;
  sidebarStore: SidebarStore;
  t: (key: string) => string;
  conversationRuntimeCacheRef: MutableRefObject<Map<string, ConversationRuntimeEntry>>;
};

export function useCurrentPendingHistoryItem(params: CurrentPendingHistoryItemParams) {
  const {
    conversationState,
    currentConversationCreatedAt,
    currentConversationId,
    currentConversationSessionId,
    historyItems,
    isConversationRunning,
    isSending,
    activeSelectedModel,
    displayedConversationWorkdir,
    sidebarScope,
    sidebarStore,
    t,
    conversationRuntimeCacheRef,
  } = params;

  // biome-ignore lint/correctness/useExhaustiveDependencies: The runtime cache is a mutable registry sampled when the visible conversation summary inputs change.
  useEffect(() => {
    const currentItem = historyItems.find((item) => item.id === currentConversationId);
    if (currentItem) {
      return;
    }

    if (!currentConversationId || (!isSending && !isConversationRunning(currentConversationId))) {
      return;
    }

    const runtimeEntry = conversationRuntimeCacheRef.current.get(currentConversationId);
    const currentState = runtimeEntry?.state ?? conversationState;
    const fallbackTitle = buildFallbackConversationTitle(
      getFirstUserMessageText(buildRequestContext(currentState)),
    );
    const providerId =
      activeSelectedModel?.customProviderId ??
      sidebarStore.peek(currentConversationId)?.providerId ??
      "pending";
    const model =
      activeSelectedModel?.model ?? sidebarStore.peek(currentConversationId)?.model ?? "pending";

    const pendingConversationTitle = t("chat.pendingTitle");
    const pendingItem = createPendingHistoryItem({
      conversationId: currentConversationId,
      title:
        fallbackTitle && fallbackTitle !== pendingConversationTitle
          ? fallbackTitle
          : pendingConversationTitle,
      providerId,
      model,
      sessionId: currentConversationSessionId,
      cwd: displayedConversationWorkdir || undefined,
      createdAt: currentConversationCreatedAt,
      updatedAt: Date.now(),
      parentId: childConversationRelation(currentConversationId)?.parentId,
    });
    // 会话不属于当前工作区作用域时（例如流式进行中切换了工作区），不往
    // 侧栏强插 pending 行：它本就不该出现在新工作区的列表里，反复重插
    // 会与作用域过滤互相打架，形成无限更新循环导致页面崩溃。
    if (!conversationMatchesScope(pendingItem, sidebarScope)) {
      return;
    }
    sidebarStore.upsertLocal(pendingItem);
  }, [
    conversationState,
    currentConversationCreatedAt,
    currentConversationId,
    currentConversationSessionId,
    historyItems,
    isConversationRunning,
    isSending,
    activeSelectedModel,
    displayedConversationWorkdir,
    sidebarScope,
    sidebarStore,
    t,
  ]);
}
