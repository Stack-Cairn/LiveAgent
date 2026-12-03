import type { Context } from "@liveagent/app/lib/agentTypes";

export {
  buildModelOptions,
  groupModelOptionsByProvider,
  type ModelOptionGroup,
  type ProviderSortMode,
  persistProviderSortMode,
  readStoredProviderSortMode,
  sortModelOptionGroups,
} from "@liveagent/ui/lib/models/modelOptions";
export { isAbortLikeError } from "@liveagent/ui/lib/providers/errorMessage";

import type { PendingUploadedFile } from "@liveagent/ui/lib/chat/uploadedFiles";
import { buildUserMessageDisplayText } from "@liveagent/ui/lib/chat/userMessageText";
import { createUuid } from "@liveagent/ui/lib/shared/id";
import type { Locale } from "../../../i18n/config";
import type { ChatHistorySummary } from "../history/chatHistory";
import { getMessageText } from "../messages/uiMessages";

const FALLBACK_TITLE_MAX_CHARS = 48;
const TITLE_LOOKAHEAD_TIMEOUT_MS = 1_200;
const TITLE_MAX_LATIN_WORDS = 10;
const TITLE_MAX_CJK_CHARS = 24;
const TITLE_MAX_CHARS = 80;
// Global on purpose: only ever used with String#match below, never with #test
// (a sticky lastIndex would make alternating calls disagree).
const CJK_CHAR_PATTERN = /[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff]/g;

// Must match BRANCH_DEFAULT_TITLE in src-tauri/src/commands/history/chat_history/branch.rs.
export const BRANCH_CONVERSATION_DEFAULT_TITLE = "新分支";

/** System prompt for the lightweight first-turn title job. Follows UI locale. */
export function buildConversationTitleSystemPrompt(locale: Locale) {
  if (locale === "zh-CN") {
    return "你负责生成简洁的会话标题。只输出标题本身，不要解释、不要引号。标题必须使用简体中文；专有名词（如 Grok、API）可保留原文。";
  }
  return "You generate concise conversation titles. Output the title only, with no extra explanation or quotes.";
}

/**
 * User prompt for the title job. Language follows the app UI locale so Chinese
 * installs no longer get English titles by default.
 */
export function buildConversationTitlePrompt(content: string, locale: Locale) {
  if (locale === "zh-CN") {
    return `根据以下内容，为本次会话生成一个简练的简体中文标题（约 8～18 个字，概括主题，不要照抄整句问话），直接输出标题，不要其他内容：\n${content}`;
  }
  return `Based on the following content, generate a title within 10 words for this conversation and output it directly without any other content:\n${content}`;
}

/**
 * Shared title normalizer: also used to sanitize titles the user types in the
 * sidebar rename box, so it must never shorten a title more than the historical
 * latin word/char caps did.
 */
export function normalizeConversationTitle(raw: string) {
  const singleLine = raw
    .replace(/[\r\n]+/g, " ")
    .replace(/\s+/g, " ")
    .replace(/^[`"'""‘’]+|[`"'""‘’]+$/g, "")
    .trim();

  if (!singleLine) return "";

  const words = singleLine.split(" ").filter(Boolean);
  const limitedWords =
    words.length > TITLE_MAX_LATIN_WORDS
      ? words.slice(0, TITLE_MAX_LATIN_WORDS).join(" ")
      : singleLine;
  return limitedWords.slice(0, TITLE_MAX_CHARS).trim();
}

/**
 * Normalizer for model-generated titles only. CJK titles are character-dense
 * and usually unspaced, so the latin word cap would let them run the full 80
 * chars; cap those by character count instead. Applies only when the title is
 * predominantly CJK, so a latin title containing a stray CJK token keeps the
 * word cap. Never used on user-typed renames.
 */
export function normalizeGeneratedConversationTitle(raw: string) {
  const title = normalizeConversationTitle(raw);
  if (!title) return "";

  // Code points, not UTF-16 units: slicing mid-surrogate would leave a lone
  // half that renders as U+FFFD.
  const chars = Array.from(title);
  const cjkCount = title.match(CJK_CHAR_PATTERN)?.length ?? 0;
  if (cjkCount * 2 < chars.length) return title;

  return chars.length > TITLE_MAX_CJK_CHARS
    ? chars.slice(0, TITLE_MAX_CJK_CHARS).join("").trim()
    : title;
}

export function buildFallbackConversationTitle(content: string) {
  const singleLine = content.replace(/\s+/g, " ").trim();
  if (!singleLine) return "新对话";
  if (singleLine.length <= FALLBACK_TITLE_MAX_CHARS) return singleLine;
  return `${singleLine.slice(0, FALLBACK_TITLE_MAX_CHARS).trimEnd()}...`;
}

/**
 * Readable text of a sent message for the fallback title and the title model:
 * reference and mention tokens as their chip text, quotes and comment blocks
 * dropped; the uploaded files' names when no text is left.
 */
export function buildTitleSourceText(
  text: string,
  uploadedFiles: readonly PendingUploadedFile[],
): string {
  return (
    buildUserMessageDisplayText(text, uploadedFiles) ||
    uploadedFiles.map((file) => file.fileName).join(", ")
  );
}

/** A turn's fallback title: the conversation's first user message, else the turn's title source. */
export function buildTurnFallbackTitle(context: Context, titleSourceText: string) {
  return buildFallbackConversationTitle(getFirstUserMessageText(context) || titleSourceText);
}

const TRAILING_ELLIPSIS_PATTERN = /(?:\.{3}|…)$/u;

function normalizeTitleForComparison(title: string) {
  const singleLine = title.replace(/\s+/g, " ").trim();
  const truncated = TRAILING_ELLIPSIS_PATTERN.test(singleLine);
  return { text: singleLine.replace(TRAILING_ELLIPSIS_PATTERN, "").trimEnd(), truncated };
}

/**
 * Whether `title` is still an automatic title: one of the `defaults` the
 * frontend stored (pending, first-message fallback), or the same first
 * message truncated differently. K-brain derives its own session title from
 * the first message ("…" at its own length) and sidebar sync can replace the
 * frontend fallback ("..." at 48 chars) with it before the generated title
 * lands, so an exact comparison wrongly treats it as a manual rename. Any
 * other title is a user rename and must never be overwritten.
 */
export function isAutoConversationTitle(
  title: string,
  defaults: readonly (string | null | undefined)[],
) {
  const current = normalizeTitleForComparison(title);
  if (!current.text) return true;
  for (const candidate of defaults) {
    if (!candidate) continue;
    const auto = normalizeTitleForComparison(candidate);
    if (!auto.text) continue;
    if (auto.text === current.text && auto.truncated === current.truncated) return true;
    if (current.truncated && auto.text.startsWith(current.text)) return true;
    if (auto.truncated && current.text.startsWith(auto.text)) return true;
  }
  return false;
}

export function getFirstUserMessageText(context: Context) {
  for (const message of context.messages) {
    if (message.role !== "user") continue;
    const text = getMessageText(message).trim();
    if (text) return text;
  }
  return "";
}

export function waitForTitleLookahead<T>(promise: Promise<T>) {
  return Promise.race([
    promise,
    new Promise<null>((resolve) => {
      window.setTimeout(() => resolve(null), TITLE_LOOKAHEAD_TIMEOUT_MS);
    }),
  ]);
}

export function createPendingHistoryItem(params: {
  conversationId: string;
  // The localized pending title (t("chat.pendingTitle")) — callers own i18n.
  title: string;
  providerId: string;
  model: string;
  sessionId?: string;
  cwd?: string;
  createdAt: number;
  updatedAt?: number;
  /** Parent conversation of a child session started here. */
  parentId?: string;
}) {
  const {
    conversationId,
    title,
    providerId,
    model,
    sessionId,
    cwd,
    createdAt,
    updatedAt = Date.now(),
    parentId,
  } = params;
  return {
    id: conversationId,
    title,
    providerId,
    model,
    sessionId,
    cwd,
    createdAt,
    updatedAt,
    // Spread only when set: a local upsert without the key keeps an existing parent.
    ...(parentId ? { parentId, origin: "user" as const } : {}),
    isPending: true,
  } satisfies ChatHistorySummary;
}

export function createConversationIdentity() {
  const conversationId = createUuid();
  return {
    conversationId,
    sessionId: conversationId,
    createdAt: Date.now(),
  };
}
