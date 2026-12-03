// The primary stage's composer command host, moved out of GatewayAppView.tsx unchanged
// (file-size budget); /child is wired in through startChildConversation.
import { t as translate } from "@liveagent/ui/i18n/index";
import type { ComposerCommandHost } from "@liveagent/ui/lib/chat/composerCommands";
import { parseModelValue } from "@liveagent/ui/lib/models/modelValue";
import { useMemo, useRef } from "react";
import type { GatewayAppViewModel } from "../GatewayApp";
import { isLocalDraftConversationId } from "../gatewayLocalDraft";
import { sendComposerCommandTurn } from "../sendComposerCommandTurn";
import { createWebComposerCommandHost } from "../webComposerCommandHost";

type ComposerCommandHostSource = Pick<
  GatewayAppViewModel,
  | "api"
  | "chatRuntimeControlsForCurrentProvider"
  | "displayedConversationWorkdir"
  | "getDisplayedConversationId"
  | "handleManualCompact"
  | "handleSelectModel"
  | "isConversationBusy"
  | "modelOptions"
  | "queuedChatEditSessionRef"
  | "sendChat"
  | "settings"
>;

export function useGatewayComposerCommandHost(
  source: ComposerCommandHostSource,
  /** /child for the displayed conversation; undefined hides the command. */
  startChildConversation?: () => void,
): ComposerCommandHost {
  const {
    api,
    chatRuntimeControlsForCurrentProvider,
    displayedConversationWorkdir,
    getDisplayedConversationId,
    handleManualCompact,
    handleSelectModel,
    isConversationBusy,
    modelOptions,
    queuedChatEditSessionRef,
    sendChat,
    settings,
  } = source;
  // 输入框“/”指令宿主：引用只随 api、工作目录和语言变化（输入框按宿主引用重新拉
  // 指令目录），动作与状态读数经 ref 取最新值——sendChat 等每次渲染都是新函数。
  const composerCommandLatestRef = useRef({
    handleManualCompact,
    handleSelectModel,
    isConversationBusy,
    modelOptions,
    runtimeControls: chatRuntimeControlsForCurrentProvider,
    sendChat,
  });
  composerCommandLatestRef.current = {
    handleManualCompact,
    handleSelectModel,
    isConversationBusy,
    modelOptions,
    runtimeControls: chatRuntimeControlsForCurrentProvider,
    sendChat,
  };
  return useMemo<ComposerCommandHost>(
    () => ({
      ...createWebComposerCommandHost({
        t: (key) => translate(key, settings.locale),
        client: api ?? undefined,
        getConversationId: () => {
          const id = getDisplayedConversationId();
          return isLocalDraftConversationId(id) ? undefined : id;
        },
        getWorkdir: () => displayedConversationWorkdir || undefined,
        getRuntimeControls: () => composerCommandLatestRef.current.runtimeControls,
        sendTurn: (text, command, runtimeControls) =>
          sendComposerCommandTurn(
            composerCommandLatestRef.current.sendChat,
            (key) => translate(key, settings.locale),
            text,
            command,
            {
              runtimeControls,
              isBusy: () =>
                composerCommandLatestRef.current.isConversationBusy(getDisplayedConversationId()),
            },
          ),
        compact: () => composerCommandLatestRef.current.handleManualCompact(),
        getModelOptions: () => composerCommandLatestRef.current.modelOptions,
        selectModel: (value) => {
          const selection = parseModelValue(value);
          if (selection) composerCommandLatestRef.current.handleSelectModel(selection);
        },
        startChildConversation,
      }),
      // 正在编辑排队消息时，发送是保存编辑，不按指令执行。
      isDraftReserved: () =>
        queuedChatEditSessionRef.current?.conversationId === getDisplayedConversationId(),
    }),
    [
      api,
      displayedConversationWorkdir,
      getDisplayedConversationId,
      queuedChatEditSessionRef,
      settings.locale,
      startChildConversation,
    ],
  );
}
