import type { GatewayWebSocketClientLike } from "@/lib/gatewaySocket";
import type { TranscriptStore } from "../transcript/transcriptStore";
import type { ConversationStreamHandlers } from "./streamTypes";

type Connection = Pick<
  GatewayWebSocketClientLike,
  "subscribeConversationStream" | "resyncConversation"
>;
type Binding = {
  store: TranscriptStore;
  observers: Set<Partial<ConversationStreamHandlers>>;
  release: () => void;
};
const connections = new WeakMap<Connection, Map<string, Binding>>();

// A parent and any open child panes must feed the same store exactly once per event.
export function retainTranscriptStream(
  api: Connection,
  conversationId: string,
  store: TranscriptStore,
  observer: Partial<ConversationStreamHandlers> = {},
) {
  const bindings = connections.get(api) ?? new Map<string, Binding>();
  connections.set(api, bindings);
  let binding = bindings.get(conversationId);
  if (!binding || binding.store !== store) {
    binding?.release();
    const observers = new Set([observer]);
    const release = api.subscribeConversationStream(conversationId, {
      onSync: (result) => {
        store.applySync(result);
        for (const item of observers) item.onSync?.(result);
      },
      onEvent: (event) => {
        store.applyEvent(event);
        for (const item of observers) item.onEvent?.(event);
      },
    });
    binding = { store, observers, release };
    bindings.set(conversationId, binding);
  } else {
    binding.observers.add(observer);
    // A pane joining an existing background subscription still needs its initial activity sync.
    if (observer.onSync) api.resyncConversation(conversationId);
  }
  const current = binding;
  return () => {
    if (
      current.observers.delete(observer) &&
      current.observers.size === 0 &&
      bindings.get(conversationId) === current
    ) {
      current.release();
      bindings.delete(conversationId);
    }
  };
}
