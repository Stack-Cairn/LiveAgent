// Re-attaching to K-brain runs after every session sync: a summary with `active_run` (and no
// other process running it, and no turn of this desktop in it) is a run K-brain started on its
// own — a child session's task — or one that kept running while the desktop restarted. The
// first sync after start-up is the restart case. The hook also lends ChatPage's send pipeline
// to followKBrainRun, which the StartSession tool result uses as well.

import type { SidebarConversation } from "@liveagent/ui/lib/sidebar/types";
import { type MutableRefObject, useEffect, useRef } from "react";
import { kBrainSidebarSync } from "../../../lib/kbrain/sidebarSync";
import type {
  EnsureGatewayBridgeConversationReadyOptions,
  SendChatAction,
} from "../gateway/gatewayBridgeTypes";
import { type FollowRunHost, followKBrainRun, setFollowRunHost } from "./followRun";

export type FollowActiveRunsParams = {
  /** Only the K-brain backend starts runs on its own. */
  kBrainBackendEnabled: boolean;
  isRunning: (conversationId: string) => boolean;
  sendActionRef: MutableRefObject<SendChatAction>;
  ensureGatewayBridgeConversationReadyRef: MutableRefObject<
    (id: string, options?: EnsureGatewayBridgeConversationReadyOptions) => Promise<string>
  >;
};

/** Runs to attach to among synced summaries. */
export function activeRunsToFollow(
  conversations: readonly SidebarConversation[],
  isRunning: (conversationId: string) => boolean,
): Array<{ kbrainSessionId: string; clientRequestId: string }> {
  const runs: Array<{ kbrainSessionId: string; clientRequestId: string }> = [];
  for (const conversation of conversations) {
    const clientRequestId = conversation.activeRun?.clientRequestId.trim();
    const kbrainSessionId = conversation.sessionId?.trim();
    if (!clientRequestId || !kbrainSessionId || conversation.externalRun) continue;
    if (conversation.isPending || isRunning(conversation.id)) continue;
    runs.push({ kbrainSessionId, clientRequestId });
  }
  return runs;
}

export function useFollowActiveRuns(params: FollowActiveRunsParams) {
  const latest = useRef(params);
  latest.current = params;
  const enabled = params.kBrainBackendEnabled;
  useEffect(() => {
    if (!enabled) return;
    const host: FollowRunHost = {
      isRunning: (conversationId) => latest.current.isRunning(conversationId),
      // A fresh read: the cached runtime may predate the task message K-brain just wrote.
      load: (conversationId) =>
        latest.current.ensureGatewayBridgeConversationReadyRef.current(conversationId, {
          rebased: true,
        }),
      follow: (conversationId, clientRequestId) =>
        latest.current.sendActionRef.current({
          conversationIdOverride: conversationId,
          followClientRequestId: clientRequestId,
          // K-brain runs the task as an agent turn whatever this desktop's default mode is.
          executionModeOverride: "tools",
          textOverride: "",
          uploadedFilesOverride: [],
          preserveComposerOnStart: true,
        }),
    };
    setFollowRunHost(host);
    const visit = (conversations: readonly SidebarConversation[]) => {
      for (const run of activeRunsToFollow(conversations, host.isRunning)) {
        void followKBrainRun(run, host);
      }
    };
    const unsubscribe = kBrainSidebarSync.subscribe((event) => {
      if (event.kind === "reset") visit(event.conversations);
      else if (event.kind === "upsert") visit([event.conversation]);
    });
    return () => {
      unsubscribe();
      setFollowRunHost(null);
    };
  }, [enabled]);
}
