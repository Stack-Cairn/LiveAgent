import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { buildFallbackConversationTitle, isAutoConversationTitle } = loader.loadModule(
  "src/lib/chat/page/chatPageHelpers.ts",
);

const firstMessage =
  "#slowtitle A rather long first message so that the derived fallback title needs truncation by both sides of the stack.";
const fallback = buildFallbackConversationTitle(firstMessage);

test("a K-brain first-message title still counts as automatic", () => {
  // Sidebar sync replaced the frontend fallback ("..." at 48 chars) with the
  // session title K-brain derived from the same message ("…" at its length).
  const kbrainTitle = "#slowtitle A rather long first message so that the derived fall…";
  assert.notEqual(kbrainTitle, fallback);
  assert.equal(isAutoConversationTitle(kbrainTitle, [fallback, "New conversation"]), true);
});

test("exact defaults count as automatic", () => {
  assert.equal(isAutoConversationTitle(fallback, [fallback]), true);
  assert.equal(isAutoConversationTitle("New conversation", [fallback, "New conversation"]), true);
  assert.equal(isAutoConversationTitle("Short message", ["Short message"]), true);
});

test("a manual rename is never treated as automatic", () => {
  assert.equal(isAutoConversationTitle("Release planning", [fallback, "New conversation"]), false);
  // A rename that merely starts like the message is still a rename unless it
  // is visibly truncated.
  assert.equal(isAutoConversationTitle("#slowtitle A rather long", [fallback]), false);
  assert.equal(isAutoConversationTitle("Short", ["Short message"]), false);
});

// ---- K-brain's server-derived fallback title and the readable projection ----

const { buildKBrainSessionFallbackTitle } = loader.loadModule("src/lib/kbrain/sessionTitle.ts");
const { buildUserMessageDisplayText } = loader.loadModule(
  "@liveagent/ui/lib/chat/userMessageText.ts",
);
const { formatCodeMentionToken, formatConversationMentionToken, formatFileMentionToken } =
  loader.loadModule("@liveagent/ui/lib/chat/mentionReferences.ts");
const { COMPOSER_COMMENTS_HEADING } = loader.loadModule(
  "@liveagent/ui/lib/chat/composerComments.ts",
);

const referencedConversation = {
  id: "0b9a44ee-074d-469c-8ffe-a8ec317361b2",
  title: "WebUI 会话列表同步排查",
};
const referenceLedPrompt = `${formatConversationMentionToken(referencedConversation)} 把它最早讨论的内容也读出来`;

/** The candidates persistConversation hands the K-brain title loop. */
function automaticCandidates(prompt) {
  const fallback = buildFallbackConversationTitle(buildUserMessageDisplayText(prompt));
  return [fallback, fallback, "New conversation", buildKBrainSessionFallbackTitle(prompt)];
}

test("K-brain fallback title mirrors saveMessages: fields joined, 63 runes plus an ellipsis", () => {
  assert.equal(buildKBrainSessionFallbackTitle("Short message"), "Short message");
  assert.equal(buildKBrainSessionFallbackTitle(""), "");
  const exact = "a".repeat(64);
  assert.equal(buildKBrainSessionFallbackTitle(exact), exact);
  assert.equal(buildKBrainSessionFallbackTitle("a".repeat(65)), `${"a".repeat(63)}…`);
  // strings.Fields splits on every Unicode White_Space character, NEL and NBSP included.
  assert.equal(
    buildKBrainSessionFallbackTitle("  one\t\ttwo\n\nthree four\u0085five　six  "),
    "one two three four five six",
  );
});

test("K-brain fallback title counts runes, so emoji and CJK are never split", () => {
  const emoji = buildKBrainSessionFallbackTitle("😀".repeat(70));
  assert.equal(Array.from(emoji).length, 64);
  assert.equal(emoji, `${"😀".repeat(63)}…`);
  assert.equal(emoji.isWellFormed(), true);
  const cjk = buildKBrainSessionFallbackTitle("会".repeat(70));
  assert.equal(cjk, `${"会".repeat(63)}…`);
  // 64 emoji are 128 UTF-16 units but still within the limit.
  assert.equal(buildKBrainSessionFallbackTitle("😀".repeat(64)), "😀".repeat(64));
});

test("reference-led prompt: K-brain's raw token title counts as automatic", () => {
  const kbrainTitle = buildKBrainSessionFallbackTitle(referenceLedPrompt);
  assert.ok(kbrainTitle.startsWith("[conversation: WebUI"), kbrainTitle);
  assert.ok(kbrainTitle.endsWith("…"), kbrainTitle);
  assert.equal(Array.from(kbrainTitle).length, 64);
  const [readable] = automaticCandidates(referenceLedPrompt);
  assert.equal(readable, "WebUI 会话列表同步排查 把它最早讨论的内容也读出来");
  // The readable fallback alone no longer matches the raw token title...
  assert.equal(isAutoConversationTitle(kbrainTitle, [readable, "New conversation"]), false);
  // ...the K-brain candidate computed from the sent prompt does.
  assert.equal(isAutoConversationTitle(kbrainTitle, automaticCandidates(referenceLedPrompt)), true);
});

test("skill-led, file-mention-led and whitespace-heavy prompts: K-brain title is automatic", () => {
  const fileToken = formatFileMentionToken({
    path: "crates/agent-gui/src/pages/ChatPage.tsx",
    kind: "file",
  });
  const prompts = [
    "/code-review 检查这个分支",
    `/code-review   ${fileToken}\n\n  看看   标题逻辑`,
    `${fileToken} 为什么这么长`,
    `\n\n   ${fileToken}\t\t为什么\n\n这么长   `,
  ];
  for (const prompt of prompts) {
    const kbrainTitle = buildKBrainSessionFallbackTitle(prompt);
    assert.equal(isAutoConversationTitle(kbrainTitle, automaticCandidates(prompt)), true, prompt);
  }
  const [fileReadable] = automaticCandidates(`${fileToken} 为什么这么长`);
  assert.equal(fileReadable, "ChatPage.tsx 为什么这么长");
});

test("long prompt truncated by K-brain in the middle of a token is still automatic", () => {
  const codeToken = formatCodeMentionToken({
    path: "crates/agent-gui/src/pages/chat/runtime/useSendChatTurn.ts",
    startLine: 600,
    endLine: 720,
  });
  const prompt = `${codeToken} 这段为什么把原始标记当标题`;
  const kbrainTitle = buildKBrainSessionFallbackTitle(prompt);
  // Cut inside the markdown destination, well before the typed text.
  assert.ok(kbrainTitle.includes("](crates/agent-gui/src/pages/chat/"), kbrainTitle);
  assert.ok(!kbrainTitle.includes("这段"), kbrainTitle);
  assert.equal(isAutoConversationTitle(kbrainTitle, automaticCandidates(prompt)), true);
});

test("a manual rename that merely resembles the K-brain title prefix is not automatic", () => {
  const candidates = automaticCandidates(referenceLedPrompt);
  for (const rename of [
    "[conversation: WebUI",
    "[conversation: WebUI 会话列表同步排查]",
    "WebUI 会话列表",
    "Read WebUI history",
  ]) {
    assert.equal(isAutoConversationTitle(rename, candidates), false, rename);
  }
});

test("readable projection shows each reference token as its chip text", () => {
  const cases = [
    [referenceLedPrompt, "WebUI 会话列表同步排查 把它最早讨论的内容也读出来"],
    [formatConversationMentionToken(referencedConversation), "WebUI 会话列表同步排查"],
    [`${formatFileMentionToken({ path: "src/lib/a.ts", kind: "file" })} 看看`, "a.ts 看看"],
    [`${formatFileMentionToken({ path: "src/lib", kind: "dir" })} 目录`, "lib 目录"],
    [
      `${formatCodeMentionToken({ path: "src/ChatPage.tsx", startLine: 100, endLine: 128 })} 解释`,
      "ChatPage.tsx:100～128 解释",
    ],
    [
      "[commit abc1234: Fix title sync](https://github.com/o/r/commit/abc1234def5678) 回顾",
      "abc1234 Fix title sync 回顾",
    ],
    [
      "commit abc1234: Fix title sync (abc1234def5678abc1234def5678abc1234def56) 回顾",
      "abc1234 Fix title sync 回顾",
    ],
    [
      "[git file main: src/a.ts](https://github.com/o/r/blob/abc1234def/src/a.ts) 对比",
      "a.ts@main 对比",
    ],
    ["/code-review 看看这个分支", "/code-review 看看这个分支"],
    ["/goal 修完标题", "/goal 修完标题"],
    ['app "Safari" (com.apple.Safari) 打开设置', "Safari 打开设置"],
    ["[Pasted text 1: .liveagent/uploads/pasted-text-1.txt] 总结一下", "Pasted text 1 总结一下"],
    ["> 被引用的一句话\n> 第二行\n\n请解释", "请解释"],
    ["> 只有引用", "只有引用"],
    [
      `请看这里\n\n${COMPOSER_COMMENTS_HEADING}\n\n1. On \`src/a.ts:3\`:\n> const a = 1;\n\nComment: 变量名太短`,
      "请看这里",
    ],
    [
      `${COMPOSER_COMMENTS_HEADING}\n\n1. On \`src/a.ts:3\`:\n> const a = 1;\n\nComment: 变量名太短`,
      "变量名太短",
    ],
    ["   \n  ", ""],
  ];
  for (const [text, expected] of cases) {
    assert.equal(buildUserMessageDisplayText(text), expected, text);
  }
  // A pasted-text token whose file is known shows the file's display label.
  assert.equal(
    buildUserMessageDisplayText("[Pasted text 1: uploads/p1.txt] 看看", [
      {
        relativePath: "uploads/p1.txt",
        fileName: "p1.txt",
        kind: "text",
        sizeBytes: 10,
        displayMode: "largePaste",
        displayLabel: "Pasted text 1",
      },
    ]),
    "Pasted text 1 看看",
  );
});

test("readable fallback title keeps the 48-character limit and never shows token syntax", () => {
  const prompt = `${formatConversationMentionToken({
    id: referencedConversation.id,
    title: "A very long referenced conversation title that keeps going and going",
  })} 把它最早讨论的内容也读出来`;
  const fallback = buildFallbackConversationTitle(buildUserMessageDisplayText(prompt));
  assert.ok(fallback.endsWith("..."), fallback);
  assert.ok(fallback.length <= 48 + 3, fallback);
  assert.doesNotMatch(fallback, /\[conversation:|\]\(|conversation:0b9a/);
});
