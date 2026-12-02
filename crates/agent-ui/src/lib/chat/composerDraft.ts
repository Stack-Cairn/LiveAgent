import type {
  MentionComposerCommitMention,
  MentionComposerDraft,
  MentionComposerGitFileMention,
  MentionComposerLargePaste,
} from "@liveagent/ui/components/chat/MentionComposer";
import {
  appendComposerCommentsBlock,
  type ComposerComment,
} from "@liveagent/ui/lib/chat/composerComments";
import { normalizeLogicalLineEndings } from "@liveagent/ui/lib/chat/composerText";
import {
  type ConversationMentionReference,
  escapeMarkdownReferenceLabel,
  formatAppMentionToken,
  formatCodeMentionToken,
  formatConversationMentionToken,
  formatFileMentionToken,
  formatMarkdownReferenceDestination,
  formatRoleMentionToken,
  MARKDOWN_REFERENCE_PATTERN,
  normalizeConversationMentionReferences,
  normalizeRoleMentionReferences,
  parseMarkdownConversationMentionReference,
} from "@liveagent/ui/lib/chat/mentionReferences";
import { buildComposerQuoteInsertion } from "@liveagent/ui/lib/chat/transcriptQuote";
import {
  type PendingUploadedFile,
  withPastedTextDisplayMetadata,
} from "@liveagent/ui/lib/chat/uploadedFiles";

export function buildPastedTextFileName(paste: MentionComposerLargePaste, index: number) {
  const baseName = paste.label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
  return `${baseName || `pasted-text-${index + 1}`}.txt`;
}

function formatComposerCommitMention(commit: MentionComposerCommitMention) {
  const shortSha = commit.shortSha || commit.sha.slice(0, 7);
  const subject = commit.subject.trim() || shortSha;
  const label = `commit ${shortSha}: ${subject}`;
  if (commit.githubUrl?.trim()) {
    return `[${escapeMarkdownReferenceLabel(label)}](${formatMarkdownReferenceDestination(commit.githubUrl.trim())})`;
  }
  return `${label} (${commit.sha})`;
}

function formatComposerGitFileMention(file: MentionComposerGitFileMention) {
  const refLabel = file.refName || file.shortSha || file.commitSha.slice(0, 7);
  const label = `git file ${refLabel}: ${file.path}`;
  if (file.githubUrl?.trim()) {
    return `[${escapeMarkdownReferenceLabel(label)}](${formatMarkdownReferenceDestination(file.githubUrl.trim())})`;
  }
  return `${label} (${file.commitSha})`;
}

function formatComposerDraftSegment(
  segment: Exclude<
    MentionComposerDraft["segments"][number],
    { type: "quote" } | { type: "comment" }
  >,
  pastedFileById?: Map<string, PendingUploadedFile>,
) {
  if (segment.type === "text") return segment.text;
  if (segment.type === "fileMention") return formatFileMentionToken(segment.reference);
  if (segment.type === "skillMention") return `/${segment.skill.name}`;
  if (segment.type === "appMention") return formatAppMentionToken(segment.app);
  if (segment.type === "commitMention") return formatComposerCommitMention(segment.commit);
  if (segment.type === "gitFileMention") return formatComposerGitFileMention(segment.file);
  if (segment.type === "conversationMention") {
    return formatConversationMentionToken(segment.conversation);
  }
  if (segment.type === "codeMention") return formatCodeMentionToken(segment.reference);
  if (segment.type === "roleMention") return formatRoleMentionToken(segment.role);
  const file = pastedFileById?.get(segment.paste.id);
  return file ? `[${segment.paste.label}: ${file.relativePath}]` : segment.paste.text;
}

export function buildTextFromComposerDraft(
  draft: MentionComposerDraft,
  pastedFileById?: Map<string, PendingUploadedFile>,
) {
  let text = "";
  const comments: ComposerComment[] = [];
  for (const segment of draft.segments) {
    if (segment.type === "comment") comments.push(segment.comment);
    else if (segment.type === "quote") text += buildComposerQuoteInsertion(text, segment.text);
    else text += formatComposerDraftSegment(segment, pastedFileById);
  }
  // Comment snippets are quoted verbatim (code keeps its spacing), so the
  // block joins after the non-breaking-space cleanup of the typed text.
  return appendComposerCommentsBlock(
    normalizeLogicalLineEndings(text.replace(/\u00A0/g, " ")),
    comments,
  );
}

export function mapImportedPastedTextFiles(
  pastes: MentionComposerLargePaste[],
  importedFiles: PendingUploadedFile[],
) {
  const files = importedFiles.map((file, index) => {
    const paste = pastes[index];
    return paste ? withPastedTextDisplayMetadata(file, paste) : file;
  });
  const fileByPasteId = new Map<string, PendingUploadedFile>();
  files.forEach((file, index) => {
    const paste = pastes[index];
    if (paste) fileByPasteId.set(paste.id, file);
  });
  return { files, fileByPasteId };
}

export function validateImportedPastedTextFiles(
  pastes: MentionComposerLargePaste[],
  importedFiles: PendingUploadedFile[],
  skipped: string[],
) {
  if (importedFiles.length !== pastes.length) {
    const skippedDetails = skipped.length > 0 ? `\n${skipped.join("\n")}` : "";
    throw new Error(`部分大段粘贴内容未能导入为附件。${skippedDetails}`);
  }
  return mapImportedPastedTextFiles(pastes, importedFiles);
}

/**
 * A draft for text sent without the composer (WebUI requests, queued WebUI turns, edit and
 * resend). Conversation tokens become mentions only when listed in `referencedConversations`.
 * `referencedRoles` are the roles the request names (the WebUI's own @ picks); role tokens in
 * the text never name a role, so an edited message names none.
 */
export function createTextComposerDraft(
  text: string,
  referencedConversations?: readonly ConversationMentionReference[],
  referencedRoles?: unknown,
): MentionComposerDraft {
  const normalizedText = normalizeLogicalLineEndings(text);
  const allowed = new Map(
    normalizeConversationMentionReferences(referencedConversations).map((reference) => [
      reference.id,
      reference,
    ]),
  );
  const segments: MentionComposerDraft["segments"] = [];
  const conversationMentions: ConversationMentionReference[] = [];
  let cursor = 0;
  if (allowed.size > 0) {
    for (const match of normalizedText.matchAll(MARKDOWN_REFERENCE_PATTERN)) {
      const raw = match[0];
      const start = match.index ?? cursor;
      const parsed = parseMarkdownConversationMentionReference(match[1] ?? "", match[2] ?? "");
      const reference = parsed ? allowed.get(parsed.id) : undefined;
      // The structured reference is the authorization source. The markdown
      // token only proves that the same conversation id is still present in
      // the edited text; its display title may have been normalized by another
      // transport implementation and must not revoke that authorization.
      if (!reference) continue;
      if (start > cursor)
        segments.push({ type: "text", text: normalizedText.slice(cursor, start) });
      segments.push({ type: "conversationMention", conversation: reference });
      conversationMentions.push(reference);
      cursor = start + raw.length;
    }
  }
  if (cursor < normalizedText.length) {
    segments.push({ type: "text", text: normalizedText.slice(cursor) });
  }
  return {
    segments,
    text: normalizedText,
    textWithoutLargePastes: normalizedText,
    largePastes: [],
    skillMentions: [],
    appMentions: [],
    commitMentions: [],
    gitFileMentions: [],
    conversationMentions,
    codeMentions: [],
    roleMentions: normalizeRoleMentionReferences(referencedRoles),
    isEmpty: normalizedText.trim().length === 0,
  };
}
