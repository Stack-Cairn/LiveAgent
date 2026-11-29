import type { Message } from "@liveagent/app/lib/agentTypes";

/**
 * The prompt text a K-brain run sends for a user message: its string content,
 * or its text parts joined. runKBrainConversationTurn sends exactly this, and
 * K-brain derives its fallback session title from it.
 */
export function kbrainPromptText(user: Message | undefined): string {
  return typeof user?.content === "string"
    ? user.content
    : (user?.content ?? [])
        .filter((part) => part.type === "text")
        .map((part) => part.text)
        .join("");
}

// Go's strings.Fields splits on unicode.IsSpace, which is the Unicode
// White_Space property (Latin-1: \t \n \v \f \r space U+0085 U+00A0).
const GO_FIELDS_SEPARATOR = /\p{White_Space}+/u;
const KBRAIN_SESSION_TITLE_MAX_RUNES = 64;

/**
 * The title K-brain gives a session it has not been told a title for, derived
 * from the first user message it stores. Mirrors K-brain
 * internal/session/messages.go: saveMessages (lines 21-27) sets
 * `truncate(strings.Join(strings.Fields(m.TextContent()), " "), 64)` and
 * truncate (lines 186-192) counts runes (code points, not bytes or UTF-16
 * units) and keeps the first 63 plus "…" when the text is longer than 64.
 * `prompt` must be the prompt as sent (kbrainPromptText), including any
 * attachment instructions; LiveAgent's own fallback title is derived from the
 * typed text and differs from this.
 */
export function buildKBrainSessionFallbackTitle(prompt: string): string {
  const collapsed = prompt.split(GO_FIELDS_SEPARATOR).filter(Boolean).join(" ");
  const runes = Array.from(collapsed);
  if (runes.length <= KBRAIN_SESSION_TITLE_MAX_RUNES) return collapsed;
  return `${runes.slice(0, KBRAIN_SESSION_TITLE_MAX_RUNES - 1).join("")}…`;
}
