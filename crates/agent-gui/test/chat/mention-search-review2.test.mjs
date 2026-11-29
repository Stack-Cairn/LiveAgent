// Review (round 2) regression for the "@ → 会话" keyword search
// (crates/agent-ui/src/components/chat/MentionComposer.tsx + mergeConversationSearch in
// crates/agent-ui/src/lib/chat/mentionConversationScope.ts).
//
// Every local candidate now shares the current workspace (scopeMentionConversations), and
// the local filter still matches the query against `cwd`. A query that is part of the
// workspace path therefore matches every local conversation; mergeConversationSearch then
// sorts the server's keyword hits among them by recency, so a hit older than the 30 most
// recent conversations of the workspace is cut by MAX_SUGGESTIONS and never shown. Before
// this change the server hits were listed first.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const noop = () => {};
const EmptyIcon = () => null;
const stableLocale = { locale: "en-US", t: (key) => key };
const emptyIcons = new Proxy(
  {},
  {
    get: (_target, key) =>
      key === "__esModule" ? true : String(key).endsWith("_SVG_MARKUP") ? "<svg></svg>" : EmptyIcon,
  },
);

function placeCaretAtEnd(editor) {
  const range = document.createRange();
  range.setStart(editor.firstChild, editor.firstChild.textContent.length);
  range.collapse(true);
  const selection = window.getSelection();
  selection.removeAllRanges();
  selection.addRange(range);
}

test("a keyword hit from the history search is listed even when the query is part of the workspace path", async () => {
  const env = await createDomTestEnv({
    mocks: {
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
    const { scopeMentionConversations } = env.loadModule(
      "@liveagent/ui/lib/chat/mentionConversationScope.ts",
    );
    const workdir = "/home/dev/web/shop";
    // 31 recent conversations of the workspace, none of them about the keyword.
    const sidebarRows = Array.from({ length: 31 }, (_, index) => ({
      id: `recent-${index}`,
      title: `Recent task ${index}`,
      cwd: workdir,
      updatedAt: 1_000 + index,
    }));
    // What the host passes: the same-workspace list (useConversationMentions).
    const conversations = scopeMentionConversations(sidebarRows, {
      currentConversationId: "current",
      currentWorkdir: workdir,
    });
    const searchQueries = [];
    // The persisted conversation whose messages contain the keyword, older than all of them.
    const searchConversations = async (query) => {
      searchQueries.push(query);
      return [
        {
          id: "old-hit",
          title: "Checkout websocket reconnect",
          cwd: workdir,
          updatedAt: 1,
          searchPreview: "the web socket drops after 30 s",
        },
      ];
    };

    const host = document.createElement("div");
    document.body.append(host);
    const root = env.createRoot(host);
    await env.act(async () =>
      root.render(
        env.React.createElement(MentionComposer, {
          workdir: "",
          enabledSkills: [],
          conversations,
          searchConversations,
          conversationMentionsEnabled: true,
          currentConversationId: "current",
          mentionApps: [],
          onSend: noop,
        }),
      ),
    );
    const editor = host.querySelector('[role="textbox"]');
    const typeText = async (value) => {
      await env.act(async () => {
        editor.focus();
        editor.textContent = value;
        placeCaretAtEnd(editor);
        editor.dispatchEvent(new window.Event("input", { bubbles: true }));
      });
      await env.act(async () => new Promise((resolve) => setTimeout(resolve, 250)));
    };
    const options = () =>
      [...document.querySelectorAll('[role="option"]')].map((node) => node.textContent ?? "");

    await typeText("@");
    const category = [...document.querySelectorAll('[role="option"]')].find((node) =>
      (node.textContent ?? "").includes("chat.composer.conversations"),
    );
    assert.ok(category, `the conversation category is offered (options: ${options().join(" | ")})`);
    await env.act(async () => {
      category.dispatchEvent(new window.MouseEvent("mousedown", { bubbles: true, cancelable: true }));
    });
    await env.act(async () => new Promise((resolve) => setTimeout(resolve, 50)));

    await typeText("@web");
    assert.deepEqual(searchQueries.at(-1), "web", "the keyword reached the history search");
    const listed = options();
    assert.ok(listed.length > 0, "the conversation menu shows candidates");
    assert.ok(
      listed.some((text) => text.includes("Checkout websocket reconnect")),
      `the server's keyword hit was cut from the menu; listed ${listed.length}: ${listed
        .slice(0, 3)
        .join(" | ")} ...`,
    );
    await env.act(async () => root.unmount());
    host.remove();
  } finally {
    env.cleanup?.();
  }
});
