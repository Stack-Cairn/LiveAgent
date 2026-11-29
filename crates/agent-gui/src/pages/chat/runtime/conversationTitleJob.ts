import type { SidebarStore } from "@liveagent/ui/lib/sidebar/store";
import type { MutableRefObject } from "react";
import type { Locale } from "../../../i18n/config";
import type { GatewayBridgeEventController } from "../../../lib/chat/conversation/run";
import {
  buildConversationTitlePrompt,
  buildConversationTitleSystemPrompt,
  normalizeGeneratedConversationTitle,
} from "../../../lib/chat/page/chatPageHelpers";
import { assistantMessageToText, streamAssistantMessage } from "../../../lib/providers/llm";
import type { ProviderId } from "../../../lib/settings";

type TitleJobRefValue = {
  conversationId: string;
  promise: Promise<string | null>;
} | null;

type StartConversationTitleJobParams = {
  providerId: ProviderId;
  model: string;
  runtime: Parameters<typeof streamAssistantMessage>[0]["runtime"];
  signal: AbortSignal;
  conversationId: string;
  titleSourceText: string;
  content: string;
  /**
   * UI locale; the generated title language follows it. Required so a new
   * caller cannot silently fall back to Chinese titles in an English UI.
   */
  locale: Locale;
  // Only the pending row's title is streamed into the sidebar; persisted rows
  // are renamed through the history IPC by the caller.
  sidebarStore: Pick<SidebarStore, "peek" | "upsertLocal">;
  titleJobRef: MutableRefObject<TitleJobRefValue>;
  gatewayBridgeEvents: GatewayBridgeEventController;
};

const GATEWAY_BRIDGE_TITLE_MIN_INTERVAL_MS = 250;

export function buildConversationTitleRuntime(
  runtime: Parameters<typeof streamAssistantMessage>[0]["runtime"],
): Parameters<typeof streamAssistantMessage>[0]["runtime"] {
  return {
    ...runtime,
    reasoning: "off",
    promptCachingEnabled: false,
    nativeWebSearchEnabled: false,
  };
}

export function startConversationTitleJob(params: StartConversationTitleJobParams) {
  const {
    providerId,
    model,
    runtime,
    signal,
    conversationId,
    titleSourceText,
    content,
    locale,
    sidebarStore,
    titleJobRef,
    gatewayBridgeEvents,
  } = params;
  let streamedTitle = "";
  let lastForwardedGatewayTitle = "";
  let lastForwardedGatewayTitleAt = 0;

  const forwardGatewayTitlePreview = (preview: string, force = false) => {
    const title = preview.trim();
    if (!title || title === lastForwardedGatewayTitle) {
      return;
    }
    const now = Date.now();
    if (!force && now - lastForwardedGatewayTitleAt < GATEWAY_BRIDGE_TITLE_MIN_INTERVAL_MS) {
      return;
    }
    lastForwardedGatewayTitle = title;
    lastForwardedGatewayTitleAt = now;
    gatewayBridgeEvents.queueTitle(title, force);
  };

  const titleRuntime = buildConversationTitleRuntime(runtime);

  const titlePromise = streamAssistantMessage({
    providerId,
    model,
    runtime: titleRuntime,
    signal,
    cacheRetention: "none",
    nativeWebSearch: false,
    context: {
      systemPrompt: buildConversationTitleSystemPrompt(locale),
      messages: [
        {
          role: "user",
          content: buildConversationTitlePrompt(titleSourceText || content, locale),
          timestamp: Date.now(),
        },
      ],
    },
    onTextDelta: (delta) => {
      streamedTitle += delta;
      const preview = streamedTitle
        .replace(/[\r\n]+/g, " ")
        .replace(/^[`"'""'']+|[`"'""'']+$/g, "")
        .trim();
      if (!preview) return;
      forwardGatewayTitlePreview(preview);
      const currentItem = sidebarStore.peek(conversationId);
      if (!currentItem?.isPending) return;
      sidebarStore.upsertLocal({
        ...currentItem,
        title: preview,
        updatedAt: Date.now(),
      });
    },
  })
    .then((assistant) => normalizeGeneratedConversationTitle(assistantMessageToText(assistant)))
    .then((title) => title || null)
    .catch((error: unknown) => {
      // An aborted turn cancels its title job on purpose; anything else is a
      // real generation failure the fallback title silently replaces.
      const aborted = signal.aborted || (error instanceof Error && error.name === "AbortError");
      if (!aborted) {
        console.warn("conversation title generation failed", {
          conversationId,
          reason: error instanceof Error ? error.message : String(error),
        });
      }
      return null;
    });

  titleJobRef.current = {
    conversationId,
    promise: titlePromise,
  };

  void titlePromise
    .then((resolvedTitle) => {
      if (!resolvedTitle) return;
      forwardGatewayTitlePreview(resolvedTitle, true);
      const currentItem = sidebarStore.peek(conversationId);
      if (!currentItem?.isPending) return;
      if (currentItem.title === resolvedTitle) return;
      sidebarStore.upsertLocal({
        ...currentItem,
        title: resolvedTitle,
        updatedAt: Date.now(),
      });
    })
    .catch(() => {
      // ignore title preview failures; the pending row keeps the default title
    });

  return titlePromise;
}
