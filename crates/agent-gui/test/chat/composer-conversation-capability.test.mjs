// The composer offers conversation references only on a backend with capability
// conversation_references (ChatComposerBar prop conversationReferencesSupported): rendered
// through the real components rather than matched in source. Kept apart from
// test/providers/kbrain-conversation-references.test.mjs: after that file's top-level
// non-DOM setup, the jsdom-rendered composer no longer opens its "@" menu.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const noop = () => {};
// One stable component for every icon: a fresh function per access would remount the icon on
// every render and loop the composer's layout effects.
const EmptyIcon = () => null;
const stableLocale = { locale: "en-US", t: (key) => key };
const emptyIcons = new Proxy(
  {},
  {
    get: (_target, key) =>
      key === "__esModule" ? true : String(key).endsWith("_SVG_MARKUP") ? "<svg></svg>" : EmptyIcon,
  },
);

function composerBarProps(overrides) {
  return {
    surface: "desktop",
    conversationId: "current",
    composerRef: { current: null },
    isSending: false,
    isUploadingFiles: false,
    isInputDisabled: false,
    inputPlaceholder: "Ask",
    workdir: "/w",
    enabledSkills: [],
    executionMode: "tools",
    hasModels: true,
    currentModelLabel: "m",
    modelOptions: [],
    chatRuntimeControls: { planModeEnabled: false },
    reasoningOptions: [],
    thinkingAlwaysOn: false,
    commandSafetyMode: "ask",
    onCommandSafetyModeChange: noop,
    onSend: noop,
    onStop: noop,
    onComposerBusyChange: noop,
    onSelectModel: noop,
    onSelectExecutionMode: noop,
    onChatRuntimeControlsChange: noop,
    onPickReadableFiles: noop,
    onPickWorkspaceFolder: noop,
    onPasteFiles: noop,
    pendingUploadedFiles: [],
    onRemovePendingUpload: noop,
    queuedTurns: [],
    queuePaused: false,
    onQueuePausedChange: noop,
    onRunQueuedTurnNow: noop,
    onMoveQueuedTurnUp: noop,
    onEditQueuedTurn: noop,
    onRemoveQueuedTurn: noop,
    ...overrides,
  };
}

test("ChatComposerBar offers same-workspace conversation references only with the capability", async () => {
  let composerProps = null;
  const env = await createDomTestEnv({
    mocks: {
      "@liveagent/ui/components/IconSet": emptyIcons,
      "@liveagent/ui/components/chat/fileTypeIcons": emptyIcons,
      "@liveagent/ui/components/chat/MentionComposer": {
        MentionComposer: (props) => {
          composerProps = props;
          return null;
        },
      },
    },
  });
  try {
    const { ChatComposerBar } = env.loadModule("@liveagent/ui/pages/chat/ChatComposerBar.tsx");
    const { LocaleContext } = env.loadModule("@liveagent/ui/i18n/LocaleContext.tsx");
    const host = document.createElement("div");
    document.body.append(host);
    const root = env.createRoot(host);
    const conversations = [
      { id: "older", title: "Older", cwd: "/w", updatedAt: 1 },
      { id: "elsewhere", title: "Elsewhere", cwd: "/x", updatedAt: 3 },
      { id: "current", title: "Current", cwd: "/w", updatedAt: 4 },
      { id: "newer", title: "Newer", cwd: "/w", updatedAt: 2 },
    ];
    const search = async () => [];
    const render = (overrides) =>
      env.act(async () =>
        root.render(
          env.React.createElement(
            LocaleContext.Provider,
            { value: { locale: "en-US", t: (key) => key } },
            env.React.createElement(
              ChatComposerBar,
              composerBarProps({
                mentionableConversations: conversations,
                searchMentionableConversations: search,
                ...overrides,
              }),
            ),
          ),
        ),
      );

    // A host that does not pass the capability (the WebUI) offers nothing.
    await render({});
    assert.equal(composerProps.conversationMentionsEnabled, false);
    assert.deepEqual(composerProps.conversations, []);
    assert.equal(composerProps.searchConversations, undefined);

    await render({ conversationReferencesSupported: true });
    assert.equal(composerProps.conversationMentionsEnabled, true);
    assert.deepEqual(
      composerProps.conversations.map((conversation) => conversation.id),
      ["newer", "older"],
    );
    assert.equal(composerProps.searchConversations, search);

    // Text mode never references conversations, whatever the backend supports.
    await render({ conversationReferencesSupported: true, executionMode: "text" });
    assert.equal(composerProps.conversationMentionsEnabled, false);
    assert.deepEqual(composerProps.conversations, []);
    await env.act(async () => root.unmount());
  } finally {
    env.cleanup?.();
  }
});

test("MentionComposer lists the conversation category and keeps chips only when enabled", async () => {
  const env = await createDomTestEnv({
    mocks: {
      // Stable like the real context value; a fresh `t` per render re-runs the composer's effects.
      "@liveagent/ui/i18n/index": { useLocale: () => stableLocale },
      "@liveagent/ui/components/IconSet": emptyIcons,
    },
  });
  window.HTMLElement.prototype.scrollIntoView = () => {};
  window.Range.prototype.getClientRects = () => [];
  window.Range.prototype.getBoundingClientRect = () => ({
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
    width: 0,
    height: 0,
  });
  document.execCommand = () => true;
  try {
    const { MentionComposer } = env.loadModule(
      "@liveagent/ui/components/chat/MentionComposer.tsx",
    );
    const { CONVERSATION_MENTION_ID_ATTR } = env.loadModule(
      "@liveagent/ui/components/chat/MentionComposerInternals.tsx",
    );
    const { formatConversationMentionToken } = env.loadModule(
      "@liveagent/ui/lib/chat/mentionReferences.ts",
    );
    const reference = { id: "conv-ref", title: "Referenced" };
    for (const enabled of [false, true]) {
      const host = document.createElement("div");
      document.body.append(host);
      const root = env.createRoot(host);
      const composer = env.React.createRef();
      await env.act(async () =>
        root.render(
          env.React.createElement(MentionComposer, {
            ref: composer,
            workdir: "",
            enabledSkills: [],
            conversations: [{ ...reference, cwd: "/w", updatedAt: 1 }],
            conversationMentionsEnabled: enabled,
            mentionApps: [],
            onSend: noop,
          }),
        ),
      );
      const editor = host.querySelector('[role="textbox"]');

      // Typing "@" opens the root menu; the conversation category is there only when enabled.
      await env.act(async () => {
        editor.focus();
        editor.textContent = "@";
        const range = document.createRange();
        range.setStart(editor.firstChild, 1);
        range.collapse(true);
        const selection = window.getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
        editor.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
      // The menu opens after the mention session settles.
      await env.act(async () => new Promise((resolve) => setTimeout(resolve, 50)));
      assert.ok(
        document.body.textContent.includes("chat.composer.filesAndFolders"),
        "the @ menu is open",
      );
      assert.equal(
        document.body.textContent.includes("chat.composer.conversations"),
        enabled,
        `conversation category with conversationMentionsEnabled=${enabled}`,
      );

      // A restored or pasted draft with a conversation reference keeps the chip
      // only when enabled; otherwise it degrades to its token text.
      await env.act(async () =>
        composer.current.setDraft({
          ...composer.current.getDraft(),
          segments: [
            { type: "text", text: "see " },
            { type: "conversationMention", conversation: reference },
          ],
        }),
      );
      const chips = editor.querySelectorAll(`[${CONVERSATION_MENTION_ID_ATTR}]`);
      assert.equal(chips.length, enabled ? 1 : 0);
      assert.equal(
        (editor.textContent ?? "").includes(formatConversationMentionToken(reference)),
        !enabled,
      );
      await env.act(async () => root.unmount());
      host.remove();
    }
  } finally {
    env.cleanup?.();
  }
});
