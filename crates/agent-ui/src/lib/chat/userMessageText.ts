// Pure tokenizer and plain-text projection of submitted user messages. Kept
// free of the app's React components, i18n, icons and opener shims so non-UI
// callers (the send hook, title jobs) can use it; the bubble renderer in
// userMessageContent.tsx builds on it. It still depends on `streamdown` (and
// through it react/react-dom) via markdownCitations.ts, which strips citation
// markers with the shared markdown parser.
import { COMPOSER_COMMENTS_HEADING } from "@liveagent/ui/lib/chat/composerComments";
import { normalizeLogicalLineEndings } from "@liveagent/ui/lib/chat/composerText";
import {
  type CodeMentionReference,
  type ConversationMentionReference,
  codeMentionDisplayName,
  codeMentionLineLabel,
  type FileMentionReference,
  fileMentionDisplayName,
  MARKDOWN_REFERENCE_PATTERN,
  normalizeMarkdownReferenceDestination,
  normalizeMentionPath,
  parseFileMentionPath,
  parseMarkdownCodeMentionReference,
  parseMarkdownConversationMentionReference,
  parseMarkdownFileMentionReference,
  parseMarkdownRoleMentionReference,
  type RoleMentionReference,
  unescapeMarkdownReferenceLabel,
} from "@liveagent/ui/lib/chat/mentionReferences";
import {
  type PastedTextDisplayReference,
  type PendingUploadedFile,
  parsePastedTextDisplayReferences,
} from "@liveagent/ui/lib/chat/uploadedFiles";
import { stripMarkdownCitationMarkers } from "@liveagent/ui/lib/markdownCitations";

const COMMON_SKILL_MENTION_ENV_VARS = new Set([
  "PATH",
  "HOME",
  "USER",
  "SHELL",
  "PWD",
  "TMPDIR",
  "TEMP",
  "TMP",
  "LANG",
  "TERM",
  "XDG_CONFIG_HOME",
]);

function isSkillMentionName(value: string) {
  return /^[A-Za-z0-9_:-]+$/.test(value);
}

function isCommonSkillMentionEnvVar(name: string) {
  const upper = name.toUpperCase();
  return (
    COMMON_SKILL_MENTION_ENV_VARS.has(upper) ||
    (upper.endsWith(":") && COMMON_SKILL_MENTION_ENV_VARS.has(upper.slice(0, -1)))
  );
}

export function isSkillMentionToken(token: string) {
  if (!token.startsWith("/")) return false;
  const name = token.slice(1);
  return Boolean(name) && isSkillMentionName(name) && !isCommonSkillMentionEnvVar(name);
}

export type UserMessageSegment =
  | { type: "text"; value: string }
  | { type: "mention"; reference: FileMentionReference }
  | { type: "skill"; name: string }
  | { type: "command"; name: string }
  | { type: "app"; app: AppDisplayReference }
  | { type: "commit"; commit: CommitDisplayReference }
  | { type: "gitFile"; file: GitFileDisplayReference }
  | { type: "codeRef"; reference: CodeMentionReference }
  | { type: "conversation"; reference: ConversationMentionReference }
  /** Display only: whether the role was named for the run is the run option, not this text. */
  | { type: "role"; reference: RoleMentionReference }
  | {
      type: "pastedText";
      reference: PastedTextDisplayReference;
      file: PendingUploadedFile;
    };

type UserMessageTokenizeOptions = {
  legacyInlineFileMentions?: boolean;
  /**
   * The roles the message named (its referenced_roles). Only their tokens become role chips;
   * any other role token (resent, pasted or typed) reads as `@name` text.
   */
  namedRoleIds?: readonly string[];
};

export type CommitDisplayReference = {
  sha: string;
  shortSha: string;
  subject: string;
  body?: string;
  authorName?: string;
  authorEmail?: string;
  authorDate?: string;
  fileCount?: number;
  filesChanged?: number;
  insertions?: number;
  deletions?: number;
  stat?: string;
  remoteName?: string;
  remoteUrl?: string;
  githubUrl?: string;
};

export type GitFileDisplayReference = {
  path: string;
  oldPath?: string;
  status?: string;
  commitSha: string;
  shortSha: string;
  refName: string;
  remoteName?: string;
  remoteUrl?: string;
  githubUrl?: string;
};

/** 应用提及（computer use 目标）。身份按内容分类：带路径分隔符判 path，
 *  否则判 bundle id——与 formatAppMentionToken 的序列化取向互逆。 */
export type AppDisplayReference = {
  name: string;
  bundleId?: string;
  path?: string;
};

export type CommitDetailsLoader = (
  commit: CommitDisplayReference,
) => Promise<CommitDisplayReference | null | undefined>;

function pushTextSegment(segments: UserMessageSegment[], value: string) {
  if (!value) return;
  const last = segments[segments.length - 1];
  if (last?.type === "text") {
    last.value += value;
    return;
  }
  segments.push({ type: "text", value });
}

function appendSegments(segments: UserMessageSegment[], incoming: UserMessageSegment[]) {
  for (const segment of incoming) {
    if (segment.type === "text") {
      pushTextSegment(segments, segment.value);
    } else {
      segments.push(segment);
    }
  }
}

function normalizeReferencePath(value: string) {
  return normalizeMentionPath(value);
}

function isGitHubHttpUrl(url: URL) {
  return (
    (url.protocol === "https:" || url.protocol === "http:") &&
    ["github.com", "www.github.com"].includes(url.hostname.toLowerCase())
  );
}

export function extractGitHubCommitSha(value: string) {
  try {
    const url = new URL(value);
    if (!isGitHubHttpUrl(url)) return "";
    const parts = url.pathname.split("/").filter(Boolean);
    const commitIndex = parts.findIndex((part) => part.toLowerCase() === "commit");
    const sha = commitIndex >= 0 ? (parts[commitIndex + 1] ?? "") : "";
    return /^[0-9a-f]{7,40}$/i.test(sha) ? sha : "";
  } catch {
    return "";
  }
}

export function buildGitHubCommitUrl(remoteUrl: string, sha: string) {
  const value = remoteUrl.trim();
  const commitSha = sha.trim();
  if (!value || !commitSha) return "";
  const sshMatch = /^git@github\.com:([^/\s]+)\/(.+?)(?:\.git)?$/i.exec(value);
  if (sshMatch?.[1] && sshMatch[2]) {
    return `https://github.com/${sshMatch[1]}/${sshMatch[2].replace(/\.git$/i, "")}/commit/${commitSha}`;
  }
  try {
    const url = new URL(value);
    if (!["github.com", "www.github.com"].includes(url.hostname.toLowerCase())) return "";
    const parts = url.pathname
      .replace(/^\/+|\/+$/g, "")
      .split("/")
      .filter(Boolean);
    if (parts.length < 2) return "";
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, "");
    return owner && repo ? `https://github.com/${owner}/${repo}/commit/${commitSha}` : "";
  } catch {
    return "";
  }
}

export function extractGitHubFileReference(value: string) {
  try {
    const url = new URL(value);
    if (!isGitHubHttpUrl(url)) return null;
    const parts = url.pathname.split("/").filter(Boolean);
    const blobIndex = parts.findIndex((part) => part.toLowerCase() === "blob");
    const ref = blobIndex >= 0 ? (parts[blobIndex + 1] ?? "") : "";
    const pathParts = blobIndex >= 0 ? parts.slice(blobIndex + 2) : [];
    if (!ref || pathParts.length === 0) return null;
    return {
      ref,
      path: pathParts.map((part) => decodeURIComponent(part)).join("/"),
    };
  } catch {
    return null;
  }
}

function markdownCommitReference(
  label: string,
  rawDestination: string,
): CommitDisplayReference | null {
  const normalizedLabel = unescapeMarkdownReferenceLabel(label.trim());
  const match = /^commit\s+([0-9a-f]{7,40})(?::\s*(.*))?$/i.exec(normalizedLabel);
  if (!match) return null;

  const shortSha = match[1] ?? "";
  const subject = (match[2] ?? "").trim();
  const destination = normalizeMarkdownReferenceDestination(rawDestination);
  const githubSha = extractGitHubCommitSha(destination);
  return {
    sha: githubSha || shortSha,
    shortSha,
    subject,
    githubUrl: githubSha ? destination : undefined,
  };
}

export function normalizeGitFileDisplayReference(
  file: GitFileDisplayReference,
): GitFileDisplayReference {
  const path = normalizeReferencePath(file.path);
  const commitSha = file.commitSha.trim();
  const shortSha = (file.shortSha || commitSha.slice(0, 7)).trim();
  return {
    path,
    oldPath: file.oldPath?.trim() || undefined,
    status: file.status ?? "",
    commitSha,
    shortSha,
    refName: file.refName?.trim() || shortSha,
    remoteName: file.remoteName ?? "",
    remoteUrl: file.remoteUrl ?? "",
    githubUrl: file.githubUrl?.trim() || undefined,
  };
}

function markdownGitFileReference(
  label: string,
  rawDestination: string,
): GitFileDisplayReference | null {
  const normalizedLabel = unescapeMarkdownReferenceLabel(label.trim());
  const match = /^git file\s+(.+?):\s*(.+)$/i.exec(normalizedLabel);
  if (!match) return null;
  const refName = (match[1] ?? "").trim();
  const labelPath = normalizeReferencePath(match[2] ?? "");
  const destination = normalizeMarkdownReferenceDestination(rawDestination);
  const githubFile = extractGitHubFileReference(destination);
  if (!githubFile) return null;
  const path = labelPath || githubFile?.path || "";
  if (!path || path.startsWith("/") || path.startsWith("#")) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return null;
  if (path.split("/").some((part) => !part || part === "." || part === "..")) return null;
  const commitSha = githubFile?.ref ?? "";
  return normalizeGitFileDisplayReference({
    path,
    commitSha,
    shortSha: /^[0-9a-f]{7,40}$/i.test(commitSha) ? commitSha.slice(0, 7) : commitSha,
    refName,
    githubUrl: githubFile ? destination : undefined,
  });
}

export function normalizeCommitDisplayReference(
  commit: CommitDisplayReference,
): CommitDisplayReference {
  const sha = commit.sha.trim();
  const shortSha = (commit.shortSha || sha.slice(0, 7)).trim();
  return {
    sha,
    shortSha,
    subject: commit.subject ?? "",
    body: commit.body ?? "",
    authorName: commit.authorName ?? "",
    authorEmail: commit.authorEmail ?? "",
    authorDate: commit.authorDate ?? "",
    fileCount:
      typeof commit.fileCount === "number" && Number.isFinite(commit.fileCount)
        ? commit.fileCount
        : undefined,
    filesChanged:
      typeof commit.filesChanged === "number" && Number.isFinite(commit.filesChanged)
        ? commit.filesChanged
        : undefined,
    insertions:
      typeof commit.insertions === "number" && Number.isFinite(commit.insertions)
        ? commit.insertions
        : undefined,
    deletions:
      typeof commit.deletions === "number" && Number.isFinite(commit.deletions)
        ? commit.deletions
        : undefined,
    stat: commit.stat ?? "",
    remoteName: commit.remoteName ?? "",
    remoteUrl: commit.remoteUrl ?? "",
    githubUrl: commit.githubUrl?.trim() || undefined,
  };
}

function isTokenBoundary(text: string, index: number) {
  return index === 0 || /\s/.test(text[index - 1] ?? "");
}

function inlineCommitReferenceAt(text: string, index: number) {
  if (!isTokenBoundary(text, index)) return null;
  const match = /^commit\s+([0-9a-f]{7,40})(?::\s*([^\r\n]*?))?\s+\(([0-9a-f]{7,40})\)/i.exec(
    text.slice(index),
  );
  if (!match) return null;
  const shortSha = match[1] ?? "";
  const subject = (match[2] ?? "").trim();
  const sha = match[3] ?? shortSha;
  return {
    end: index + (match[0]?.length ?? 0),
    commit: { sha, shortSha, subject } satisfies CommitDisplayReference,
  };
}

function inlineGitFileReferenceAt(text: string, index: number) {
  if (!isTokenBoundary(text, index)) return null;
  const match = /^git file\s+(.+?):\s*([^\r\n]+?)\s+\(([0-9a-f]{7,40})\)/i.exec(text.slice(index));
  if (!match) return null;
  const refName = (match[1] ?? "").trim();
  const path = normalizeReferencePath(match[2] ?? "");
  const commitSha = match[3] ?? "";
  if (!path || path.startsWith("/") || path.startsWith("#")) return null;
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(path)) return null;
  if (path.split("/").some((part) => !part || part === "." || part === "..")) return null;
  return {
    end: index + (match[0]?.length ?? 0),
    file: normalizeGitFileDisplayReference({
      path,
      commitSha,
      shortSha: commitSha.slice(0, 7),
      refName,
    }),
  };
}

/** `app "Safari" (com.apple.Safari)`——formatAppMentionToken 的逆变换。
 *  只认带括号身份的完整形态：裸 `app "Name"` 在自然语言里太常见，作为
 *  token 识别会把普通句子错渲染成 chip。 */
function inlineAppReferenceAt(text: string, index: number) {
  if (!isTokenBoundary(text, index)) return null;
  const match = /^app "([^"\r\n]{1,200})" \(([^()\r\n]{1,500})\)/.exec(text.slice(index));
  if (!match) return null;
  const name = (match[1] ?? "").trim();
  const identity = (match[2] ?? "").trim();
  if (!name || !identity) return null;
  const isPath = identity.includes("/") || identity.includes("\\");
  return {
    end: index + (match[0]?.length ?? 0),
    app: {
      name,
      bundleId: isPath ? undefined : identity,
      path: isPath ? identity : undefined,
    } satisfies AppDisplayReference,
  };
}

function tokenizeInlineMentions(
  text: string,
  options: UserMessageTokenizeOptions,
): UserMessageSegment[] {
  const segments: UserMessageSegment[] = [];
  let cursor = 0;

  for (let index = 0; index < text.length; index += 1) {
    const gitFileMatch = inlineGitFileReferenceAt(text, index);
    if (gitFileMatch) {
      if (index > cursor) {
        pushTextSegment(segments, text.slice(cursor, index));
      }
      segments.push({ type: "gitFile", file: gitFileMatch.file });
      cursor = gitFileMatch.end;
      index = gitFileMatch.end - 1;
      continue;
    }

    const commitMatch = inlineCommitReferenceAt(text, index);
    if (commitMatch) {
      if (index > cursor) {
        pushTextSegment(segments, text.slice(cursor, index));
      }
      segments.push({ type: "commit", commit: commitMatch.commit });
      cursor = commitMatch.end;
      index = commitMatch.end - 1;
      continue;
    }

    const appMatch = inlineAppReferenceAt(text, index);
    if (appMatch) {
      if (index > cursor) {
        pushTextSegment(segments, text.slice(cursor, index));
      }
      segments.push({ type: "app", app: appMatch.app });
      cursor = appMatch.end;
      index = appMatch.end - 1;
      continue;
    }

    const marker = text[index];
    if ((marker !== "/" && marker !== "@") || !isTokenBoundary(text, index)) {
      continue;
    }

    if (marker === "@") {
      if (!options.legacyInlineFileMentions) continue;
      let tokenEnd = index + 1;
      while (tokenEnd < text.length && !/\s/.test(text[tokenEnd])) {
        tokenEnd += 1;
      }
      const token = text.slice(index, tokenEnd);
      if (!/^@[^\s@][^\s]*$/.test(token)) continue;
      const reference = parseFileMentionPath(token.slice(1));
      if (!reference) continue;
      if (index > cursor) {
        pushTextSegment(segments, text.slice(cursor, index));
      }
      segments.push({ type: "mention", reference });
      cursor = tokenEnd;
      index = tokenEnd - 1;
      continue;
    }

    let nameEnd = index + 1;
    while (nameEnd < text.length && /[A-Za-z0-9_:-]/.test(text[nameEnd])) {
      nameEnd += 1;
    }
    // A slash right after the name means a filesystem path (/usr/bin), not a skill.
    if (text[nameEnd] === "/") continue;
    const token = text.slice(index, nameEnd);
    if (!isSkillMentionToken(token)) continue;
    if (index > cursor) {
      pushTextSegment(segments, text.slice(cursor, index));
    }
    segments.push({ type: "skill", name: token.slice(1) });
    cursor = nameEnd;
    index = nameEnd - 1;
  }

  if (cursor < text.length) {
    pushTextSegment(segments, text.slice(cursor));
  }

  if (segments.length === 0) {
    segments.push({ type: "text", value: text });
  }

  return segments;
}

function tokenizeMentions(text: string, options: UserMessageTokenizeOptions): UserMessageSegment[] {
  const segments: UserMessageSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(MARKDOWN_REFERENCE_PATTERN)) {
    const raw = match[0] ?? "";
    const label = match[1] ?? "";
    const destination = match[2] ?? "";
    const matchIndex = match.index ?? 0;
    const gitFile = markdownGitFileReference(label, destination);
    const commit = gitFile ? null : markdownCommitReference(label, destination);
    const codeRef =
      gitFile || commit ? null : parseMarkdownCodeMentionReference(label, destination);
    const conversation =
      gitFile || commit || codeRef
        ? null
        : parseMarkdownConversationMentionReference(label, destination);
    const role =
      gitFile || commit || codeRef || conversation
        ? null
        : parseMarkdownRoleMentionReference(label, destination);
    const reference =
      gitFile || commit || codeRef || conversation || role
        ? null
        : parseMarkdownFileMentionReference(label, destination);
    if (!gitFile && !commit && !codeRef && !conversation && !role && !reference) continue;

    if (matchIndex > cursor) {
      appendSegments(segments, tokenizeInlineMentions(text.slice(cursor, matchIndex), options));
    }
    if (gitFile) {
      segments.push({ type: "gitFile", file: gitFile });
    } else if (commit) {
      segments.push({ type: "commit", commit });
    } else if (codeRef) {
      segments.push({ type: "codeRef", reference: codeRef });
    } else if (conversation) {
      segments.push({ type: "conversation", reference: conversation });
    } else if (role) {
      if (options.namedRoleIds?.includes(role.id)) segments.push({ type: "role", reference: role });
      else pushTextSegment(segments, `@${role.name}`);
    } else if (reference) {
      segments.push({ type: "mention", reference });
    }
    cursor = matchIndex + raw.length;
  }

  if (cursor < text.length) {
    appendSegments(segments, tokenizeInlineMentions(text.slice(cursor), options));
  }

  return segments.length > 0 ? segments : tokenizeInlineMentions(text, options);
}

export function tokenizeUserMessage(
  text: string,
  pastedTextFiles: PendingUploadedFile[],
  options: UserMessageTokenizeOptions = {},
): UserMessageSegment[] {
  const fileByPath = new Map(pastedTextFiles.map((file) => [file.relativePath, file]));
  const references = parsePastedTextDisplayReferences(text);
  if (references.length === 0 || fileByPath.size === 0) {
    return tokenizeMentions(text, options);
  }

  const segments: UserMessageSegment[] = [];
  let cursor = 0;
  for (const reference of references) {
    const file = fileByPath.get(reference.relativePath);
    if (!file) continue;
    if (reference.start > cursor) {
      appendSegments(segments, tokenizeMentions(text.slice(cursor, reference.start), options));
    }
    segments.push({ type: "pastedText", reference, file });
    cursor = reference.end;
  }

  if (cursor < text.length) {
    appendSegments(segments, tokenizeMentions(text.slice(cursor), options));
  }

  return segments.length > 0 ? segments : tokenizeMentions(text, options);
}

/** The text a segment's chip shows, for places that render plain text only. */
function userMessageSegmentDisplayText(part: UserMessageSegment): string {
  if (part.type === "text") return part.value;
  if (part.type === "mention") return fileMentionDisplayName(part.reference);
  if (part.type === "skill" || part.type === "command") return `/${part.name}`;
  if (part.type === "app") return part.app.name;
  if (part.type === "commit") {
    const commit = normalizeCommitDisplayReference(part.commit);
    return [commit.shortSha || commit.sha.slice(0, 7), commit.subject.trim()]
      .filter(Boolean)
      .join(" ");
  }
  if (part.type === "gitFile") {
    const file = normalizeGitFileDisplayReference(part.file);
    const fileName = file.path.split("/").pop() || file.path;
    const refLabel = file.refName || file.shortSha;
    return refLabel ? `${fileName}@${refLabel}` : fileName;
  }
  if (part.type === "codeRef") {
    return `${codeMentionDisplayName(part.reference)}:${codeMentionLineLabel(part.reference)}`;
  }
  if (part.type === "conversation") return part.reference.title;
  if (part.type === "role") return `@${part.reference.name}`;
  return part.file.displayLabel || part.reference.label;
}

function projectUserMessageSegments(text: string, pastedTextFiles: readonly PendingUploadedFile[]) {
  if (!text.trim()) return "";
  // A pasted-text token whose file is not at hand still shows its label.
  const known = new Set(pastedTextFiles.map((file) => file.relativePath));
  const files = [...pastedTextFiles];
  for (const reference of parsePastedTextDisplayReferences(text)) {
    if (known.has(reference.relativePath)) continue;
    known.add(reference.relativePath);
    files.push({
      relativePath: reference.relativePath,
      fileName: reference.relativePath.split("/").pop() || reference.relativePath,
      kind: "text",
      sizeBytes: 0,
    });
  }
  return tokenizeUserMessage(text, files)
    .map(userMessageSegmentDisplayText)
    .join("")
    .replace(/\s+/g, " ")
    .trim();
}

const QUOTE_LINE_PATTERN = /^\s*>/;

function commentsBlockStart(text: string) {
  if (text.startsWith(`${COMPOSER_COMMENTS_HEADING}\n`)) return 0;
  return text.lastIndexOf(`\n${COMPOSER_COMMENTS_HEADING}\n`);
}

/**
 * Single-line plain-text projection of a submitted user message, for places
 * that cannot render chips (conversation titles, the title model's input).
 * Reference tokens become the text their chip shows: a conversation its title, a role `@name`,
 * a file or directory its name, a code reference `file:lines`, a commit its
 * short sha and subject, a git file `name@ref`, a skill or command `/name`, an
 * app its name, a pasted text its label. Markdown blockquotes and the trailing
 * comments block are dropped; when nothing else is left, the comments' text
 * and then the quoted text are used instead. Empty only for blank input.
 */
export function buildUserMessageDisplayText(
  text: string,
  pastedTextFiles: readonly PendingUploadedFile[] = [],
) {
  const normalized = stripMarkdownCitationMarkers(normalizeLogicalLineEndings(text));
  const blockStart = commentsBlockStart(normalized);
  const body = blockStart < 0 ? normalized : normalized.slice(0, blockStart);
  const commentsBlock = blockStart < 0 ? "" : normalized.slice(blockStart);
  const bodyLines = body.split("\n");

  const projected = projectUserMessageSegments(
    bodyLines.filter((line) => !QUOTE_LINE_PATTERN.test(line)).join("\n"),
    pastedTextFiles,
  );
  if (projected) return projected;

  const comments = commentsBlock
    .split("\n")
    .flatMap((line) => {
      const match = /^Comment:\s*(.+)$/.exec(line);
      return match?.[1] ? [match[1]] : [];
    })
    .join("\n");
  const fromComments = projectUserMessageSegments(comments, pastedTextFiles);
  if (fromComments) return fromComments;

  return projectUserMessageSegments(
    bodyLines
      .filter((line) => QUOTE_LINE_PATTERN.test(line))
      .map((line) => line.replace(/^\s*>\s?/, ""))
      .join("\n"),
    pastedTextFiles,
  );
}
