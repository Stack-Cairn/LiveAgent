import { ToolApprovalBar } from "@liveagent/ui/components/chat/ToolApprovalBar";
import { descendantsOf } from "@liveagent/ui/lib/sidebar/families";
import type { SidebarConversation } from "@liveagent/ui/lib/sidebar/types";
import { useEffect, useMemo, useSyncExternalStore } from "react";
import { answerFamilyApproval, collectConversationApprovals } from "@/lib/chat/familyToolApprovals";
import { retainTranscriptStream } from "@/lib/chat/stream/retainTranscriptStream";
import type { TranscriptStoreRegistry } from "@/lib/chat/stream/useConversationChat";
import type { TranscriptStore } from "@/lib/chat/transcript/transcriptStore";
import type { GatewayWebSocketClientLike } from "@/lib/gatewaySocket";
import { isLocalDraftConversationId } from "../gatewayLocalDraft";

export function useGatewayFamilyApprovals(
  rootId: string,
  workdir: string,
  byId: ReadonlyMap<string, SidebarConversation>,
  registry: TranscriptStoreRegistry,
  api: GatewayWebSocketClientLike | null,
) {
  const family = useMemo(() => {
    if (!rootId) return [];
    const childIds = descendantsOf([...byId.values()], rootId).map((child) => child.id);
    return [rootId, ...childIds].map((id) => ({ id, store: registry.get(id) }));
  }, [byId, registry, rootId]);
  // Keep existing wire subscriptions (and their resume cursors) when a sibling is added.
  const streams = useMemo(
    () => ({
      api,
      retained: new Map<string, { store: TranscriptStore; release: () => void }>(),
    }),
    [api],
  );
  useEffect(
    () => () => {
      for (const { release } of streams.retained.values()) release();
      streams.retained.clear();
    },
    [streams],
  );
  useEffect(() => {
    if (!streams.api) return;
    const desired = new Set<string>();
    for (const { id, store } of family) {
      if (id === rootId || isLocalDraftConversationId(id)) continue;
      desired.add(id);
      const previous = streams.retained.get(id);
      if (previous?.store === store) continue;
      previous?.release();
      streams.retained.set(id, { store, release: retainTranscriptStream(streams.api, id, store) });
    }
    for (const [id, { release }] of streams.retained) {
      if (desired.has(id)) continue;
      release();
      streams.retained.delete(id);
    }
  }, [family, rootId, streams]);
  const subscribe = useMemo(
    () => (notify: () => void) => {
      const releases = family.map(({ store }) => store.subscribe(notify));
      return () => {
        for (const release of releases) release();
      };
    },
    [family],
  );
  const read = useMemo(() => {
    const sources = family.map(({ id, store }) => {
      let snapshot = store.getSnapshot();
      const collect = (value: typeof snapshot) =>
        collectConversationApprovals(value, id, rootId, byId.get(id), workdir);
      let approvals = collect(snapshot);
      return () => {
        const next = store.getSnapshot();
        if (snapshot !== next) {
          snapshot = next;
          const updated = collect(next);
          if (approvals.length || updated.length) approvals = updated;
        }
        return approvals;
      };
    });
    let previous = sources.map((source) => source());
    let pending = previous.flat();
    return () => {
      const next = sources.map((source) => source());
      if (!next.every((items, index) => items === previous[index])) {
        previous = next;
        pending = next.flat();
      }
      return pending;
    };
  }, [byId, family, rootId, workdir]);
  const pending = useSyncExternalStore(subscribe, read, read);
  const approvalConversationIds = useMemo(
    () => new Set(pending.map((item) => item.sourceConversationId)),
    [pending],
  );
  const approvalBar =
    pending.length > 0 ? (
      <ToolApprovalBar
        pending={pending}
        workdir={workdir}
        onDecide={(_toolCallId, decision, options, item) =>
          answerFamilyApproval(item ?? pending[0], decision, rootId, options)
        }
        onDecideAll={async (decision) => {
          const outcomes = await Promise.all(
            pending.map((item) => answerFamilyApproval(item, decision, rootId)),
          );
          const failure = outcomes.find((outcome) => !outcome.ok);
          if (failure) throw new Error(failure.message || "Failed to submit the decision.");
        }}
      />
    ) : null;
  return { approvalBar, approvalConversationIds };
}
