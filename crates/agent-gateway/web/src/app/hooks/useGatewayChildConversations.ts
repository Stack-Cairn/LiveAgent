// "开子会话" on the WebUI. The new conversation is a local draft with a pending sidebar row
// under its parent; the parent rides its first message (ChatRequest.parent_conversation_id)
// and the desktop creates the K-brain session under it. Leaving the draft unsent drops the
// row and the relation. Folded families persist in customSettings.chatSidebar.
import type { SidebarSnapshot, SidebarStore } from "@liveagent/ui/lib/sidebar/store";
import type { SidebarConversation } from "@liveagent/ui/lib/sidebar/types";
import { useSidebarSelector } from "@liveagent/ui/lib/sidebar/useSidebarSelector";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { type AppSettings, updateCustomSettings } from "@/lib/settings";
import {
  clearGatewayChildConversation,
  gatewayChildConversationParent,
  gatewayChildSessionsUnsupported,
  recordGatewayChildConversation,
  resetGatewayChildSessionsSupport,
  subscribeGatewayChildSessionsSupport,
} from "./gatewayChildSessionSupport";

/** Deepest nesting K-brain accepts: a root, its children and their children. */
const MAX_CHILD_DEPTH = 3;

export function canStartGatewayChildConversation(
  conversation: SidebarConversation | undefined,
  unsupported: boolean,
): boolean {
  return (
    !!conversation &&
    !unsupported &&
    conversation.isPending !== true &&
    // A child's child is the last level K-brain accepts.
    (conversation.depth ?? 0) < MAX_CHILD_DEPTH - 1
  );
}

/** Pending sidebar row of a child draft, before its first message. */
export function gatewayChildPendingRow(
  draftId: string,
  parent: SidebarConversation,
  title: string,
  now: number,
): SidebarConversation {
  return {
    id: draftId,
    title,
    providerId: "",
    model: "",
    cwd: parent.cwd,
    messageCount: 0,
    createdAt: now,
    updatedAt: now,
    parentId: parent.id,
    origin: "user",
    depth: (parent.depth ?? 0) + 1,
    isPending: true,
  };
}

export type GatewayChildConversationsParams = {
  store: SidebarStore;
  /** Opens a blank draft and returns its id (createGatewayConversationActions). */
  startNewConversation: (options?: {
    workdir?: string;
    preserveCurrentComposerDraft?: boolean;
  }) => string;
  /** Localized t("chat.pendingTitle"). */
  pendingTitle: string;
  /** Visible conversation; leaving an unsent child abandons it. */
  currentConversationId: string;
  isConversationBusy: (conversationId: string) => boolean;
  /** The gateway socket dropped: the next connection offers the entry again. */
  connectionLost: boolean;
  collapsedFamilies: readonly string[] | undefined;
  setSettings: (updater: (prev: AppSettings) => AppSettings) => void;
  /** Brings the chat view forward before the draft opens (the sidebar menu works from any view). */
  showChat?: () => void;
};

const selectConversationIndex = (snapshot: SidebarSnapshot) => snapshot.byId;

export function useGatewayChildConversations(params: GatewayChildConversationsParams) {
  const { store, currentConversationId, connectionLost, collapsedFamilies, setSettings } = params;
  const latest = useRef(params);
  latest.current = params;
  // Only drafts started here are abandoned; other rows came from the backend.
  const startedHere = useRef(new Set<string>());
  const unsupported = useSyncExternalStore(
    subscribeGatewayChildSessionsSupport,
    gatewayChildSessionsUnsupported,
    gatewayChildSessionsUnsupported,
  );
  const conversations = useSidebarSelector(store, selectConversationIndex);

  useEffect(() => {
    if (connectionLost) resetGatewayChildSessionsSupport();
  }, [connectionLost]);

  const canStart = useCallback(
    (conversation: SidebarConversation) =>
      canStartGatewayChildConversation(conversation, unsupported),
    [unsupported],
  );

  const start = useCallback(
    (parentId: string) => {
      const current = latest.current;
      const parent = current.store.peek(parentId);
      const unsupportedNow = gatewayChildSessionsUnsupported();
      if (!parent || !canStartGatewayChildConversation(parent, unsupportedNow)) return undefined;
      current.showChat?.();
      const draftId = current.startNewConversation({
        workdir: parent.cwd,
        preserveCurrentComposerDraft: true,
      });
      recordGatewayChildConversation(draftId, parent.id);
      startedHere.current.add(draftId);
      current.store.upsertLocal(
        gatewayChildPendingRow(draftId, parent, current.pendingTitle, Date.now()),
        { reveal: true },
      );
      return draftId;
    },
    [],
  );

  // Switching away from a child that never sent anything drops its row and relation.
  const previousConversationId = useRef(currentConversationId);
  useEffect(() => {
    const previous = previousConversationId.current;
    previousConversationId.current = currentConversationId;
    if (!previous || previous === currentConversationId || !startedHere.current.has(previous)) {
      return;
    }
    startedHere.current.delete(previous);
    const current = latest.current;
    const row = current.store.peek(previous);
    const unsent = !row || (row.isPending === true && !row.messageCount);
    if (!unsent || current.isConversationBusy(previous)) return;
    if (gatewayChildConversationParent(previous)) clearGatewayChildConversation(previous);
    if (row) current.store.removeLocal(previous);
  }, [currentConversationId]);

  const handleCollapsedFamiliesChange = useCallback(
    (next: string[]) => {
      setSettings((prev) =>
        updateCustomSettings(prev, {
          chatSidebar: { ...prev.customSettings.chatSidebar, collapsedFamilies: next },
        }),
      );
    },
    [setSettings],
  );

  const canStartConversation = useCallback(
    (conversationId: string) =>
      canStartGatewayChildConversation(conversations.get(conversationId), unsupported),
    [conversations, unsupported],
  );
  const canStartCurrent = canStartConversation(currentConversationId);
  // Stable while the answer stays the same: the composer refetches its command catalog
  // whenever the command host changes.
  const startChildConversation = useMemo(
    () =>
      canStartCurrent
        ? () => {
            start(latest.current.currentConversationId);
          }
        : undefined,
    [canStartCurrent, start],
  );

  const sidebarProps = useMemo(
    () => ({
      collapsedFamilies,
      onCollapsedFamiliesChange: handleCollapsedFamiliesChange,
      canStartChild: canStart,
      onStartChild: start,
    }),
    [canStart, collapsedFamilies, handleCollapsedFamiliesChange, start],
  );

  return { canStart, canStartConversation, start, startChildConversation, sidebarProps };
}
