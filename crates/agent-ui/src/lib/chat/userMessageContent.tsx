import { openUrl } from "@liveagent/app/shims/tauriOpener";
import { getFileTypeIcon } from "@liveagent/ui/components/chat/fileTypeIcons";
import { mentionChipClassName } from "@liveagent/ui/components/chat/mentionChipStyles";
import { AppWindow, SkillIcon, Terminal } from "@liveagent/ui/components/IconSet";
import { RoleAvatar } from "@liveagent/ui/components/roles/RoleAvatar";
import { floatingSurfaceClassName } from "@liveagent/ui/components/ui/menu-surface";
import { useLocale } from "@liveagent/ui/i18n/index";
import { useAppMentionIcon } from "@liveagent/ui/lib/chat/appMentionIcons";
import { COMPOSER_ACTION_COMMAND_NAMES } from "@liveagent/ui/lib/chat/composerCommands";
import { useComposerRoles } from "@liveagent/ui/lib/chat/composerRoles";
import { normalizeLogicalLineEndings } from "@liveagent/ui/lib/chat/composerText";
import {
  type CodeMentionReference,
  type ConversationMentionReference,
  codeMentionDisplayName,
  codeMentionLineLabel,
  codeMentionTitle,
  type FileMentionReference,
  fileMentionDisplayName,
  fileMentionTitle,
  type RoleMentionReference,
} from "@liveagent/ui/lib/chat/mentionReferences";
import type {
  PastedTextDisplayReference,
  PendingUploadedFile,
} from "@liveagent/ui/lib/chat/uploadedFiles";
import {
  type AppDisplayReference,
  type CommitDetailsLoader,
  type CommitDisplayReference,
  type GitFileDisplayReference,
  normalizeCommitDisplayReference,
  normalizeGitFileDisplayReference,
  tokenizeUserMessage,
  type UserMessageSegment,
} from "@liveagent/ui/lib/chat/userMessageText";
import { stripMarkdownCitationMarkers } from "@liveagent/ui/lib/markdownCitations";
import {
  cachedDateTimeFormat,
  cachedNumberFormat,
  cachedRelativeTimeFormat,
} from "@liveagent/ui/lib/shared/intlFormatters";
import { cn } from "@liveagent/ui/lib/shared/utils";
import {
  type FocusEvent,
  type MouseEvent,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

export {
  buildGitHubCommitUrl,
  type CommitDetailsLoader,
  type CommitDisplayReference,
  extractGitHubCommitSha,
  extractGitHubFileReference,
  isSkillMentionToken,
  tokenizeUserMessage,
  type UserMessageSegment,
} from "@liveagent/ui/lib/chat/userMessageText";

function formatPastedTextCount(value: number) {
  return cachedNumberFormat(undefined, "count").format(value);
}

function formatCommitTooltipDate(value: string | undefined, locale: string) {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const absolute = cachedDateTimeFormat(locale, "commit-date", {
    year: "numeric",
    month: "long",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(date);
  const deltaSeconds = Math.round((date.getTime() - Date.now()) / 1000);
  const units: Array<{
    unit: "year" | "month" | "day" | "hour" | "minute" | "second";
    seconds: number;
  }> = [
    { unit: "year", seconds: 365 * 24 * 60 * 60 },
    { unit: "month", seconds: 30 * 24 * 60 * 60 },
    { unit: "day", seconds: 24 * 60 * 60 },
    { unit: "hour", seconds: 60 * 60 },
    { unit: "minute", seconds: 60 },
    { unit: "second", seconds: 1 },
  ];
  const selected = units.find(({ seconds }) => Math.abs(deltaSeconds) >= seconds) ?? {
    unit: "second",
    seconds: 1,
  };
  const relative = cachedRelativeTimeFormat(locale, "commit-relative", {
    numeric: "auto",
  }).format(Math.round(deltaSeconds / selected.seconds), selected.unit);
  return { relative, absolute };
}

function hasDetailedCommitInfo(commit: CommitDisplayReference) {
  return Boolean(
    commit.body?.trim() ||
      commit.authorName?.trim() ||
      commit.authorEmail?.trim() ||
      commit.authorDate?.trim() ||
      commit.remoteName?.trim() ||
      commit.remoteUrl?.trim() ||
      commit.stat?.trim() ||
      typeof commit.filesChanged === "number" ||
      typeof commit.fileCount === "number" ||
      typeof commit.insertions === "number" ||
      typeof commit.deletions === "number",
  );
}

function commitStatNumber(value: number | undefined) {
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

function GitHubMarkIcon({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      viewBox="0 0 16 16"
      fill="currentColor"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M8 0C3.58 0 0 3.58 0 8c0 3.54 2.29 6.53 5.47 7.59.4.07.55-.17.55-.38 0-.19-.01-.82-.01-1.49-2.01.37-2.53-.49-2.69-.94-.09-.23-.48-.94-.82-1.13-.28-.15-.68-.52-.01-.53.63-.01 1.08.58 1.23.82.72 1.21 1.87.87 2.33.66.07-.52.28-.87.51-1.07-1.78-.2-3.64-.89-3.64-3.95 0-.87.31-1.59.82-2.15-.08-.2-.36-1.02.08-2.12 0 0 .67-.21 2.2.82A7.6 7.6 0 0 1 8 3.86c.68 0 1.36.09 2 .27 1.53-1.04 2.2-.82 2.2-.82.44 1.1.16 1.92.08 2.12.51.56.82 1.27.82 2.15 0 3.07-1.87 3.75-3.65 3.95.29.25.54.73.54 1.48 0 1.07-.01 1.93-.01 2.2 0 .21.15.46.55.38A8.01 8.01 0 0 0 16 8c0-4.42-3.58-8-8-8Z" />
    </svg>
  );
}

function commitStatLabel(template: string, count: string) {
  return template.replace("{count}", count);
}

function CommitReferenceTooltip({
  commit,
  rect,
  onMouseEnter,
  onMouseLeave,
}: {
  commit: CommitDisplayReference;
  rect: DOMRect;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
}) {
  const { locale, t } = useLocale();
  const maxWidth = Math.min(440, window.innerWidth - 16);
  const minWidth = Math.min(200, maxWidth);
  const tooltipRef = useRef<HTMLDivElement>(null);
  const [tooltipWidth, setTooltipWidth] = useState(minWidth);
  const left = Math.min(Math.max(8, rect.left), Math.max(8, window.innerWidth - tooltipWidth - 8));
  const availableAbove = rect.top - 16;
  const availableBelow = window.innerHeight - rect.bottom - 16;
  const placeAbove = availableAbove > 260 || availableAbove > availableBelow;
  const maxHeight = Math.max(120, Math.min(520, placeAbove ? availableAbove : availableBelow));
  const top = placeAbove
    ? Math.max(8, rect.top - 8)
    : Math.min(window.innerHeight - 8, rect.bottom + 8);
  const shortSha = commit.shortSha || commit.sha.slice(0, 7);
  const subject = commit.subject.trim() || shortSha;
  const body = commit.body?.trim() ?? "";
  const author = commit.authorName?.trim() || t("chat.composer.commitTooltipUnknownAuthor");
  const authorLabel = commit.authorEmail?.trim()
    ? `${author} <${commit.authorEmail.trim()}>`
    : author;
  const date = formatCommitTooltipDate(commit.authorDate, locale);
  const detailed = hasDetailedCommitInfo(commit);
  const filesChanged = commitStatNumber(commit.filesChanged ?? commit.fileCount);
  const insertions = commitStatNumber(commit.insertions);
  const deletions = commitStatNumber(commit.deletions);
  const filesChangedLabel = commitStatLabel(
    t("chat.composer.commitTooltipFilesChanged"),
    formatPastedTextCount(filesChanged),
  );
  const insertionsLabel = commitStatLabel(
    t("chat.composer.commitTooltipInsertions"),
    formatPastedTextCount(insertions),
  );
  const deletionsLabel = commitStatLabel(
    t("chat.composer.commitTooltipDeletions"),
    formatPastedTextCount(deletions),
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: commit content changes invalidate tooltip width measurement
  useLayoutEffect(() => {
    const node = tooltipRef.current;
    if (!node) return;
    const measuredWidth = Math.ceil(node.getBoundingClientRect().width);
    setTooltipWidth(Math.min(maxWidth, Math.max(minWidth, measuredWidth)));
  }, [commit, maxWidth, minWidth]);

  return createPortal(
    // biome-ignore lint/a11y/noStaticElementInteractions: Hover handlers keep this descriptive tooltip open; it has no activation behavior.
    <div
      ref={tooltipRef}
      className={cn(
        "layer-popover fixed overflow-y-auto",
        floatingSurfaceClassName,
        "px-3 py-2.5 text-xs",
      )}
      style={{
        left,
        top,
        width: "fit-content",
        minWidth,
        maxWidth,
        maxHeight,
        transform: placeAbove ? "translateY(-100%)" : "none",
      }}
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
    >
      <div className="flex items-start gap-2">
        <GitHubMarkIcon className="mt-0.5 size-4 shrink-0 text-foreground" />
        <div className="min-w-0">
          {detailed ? (
            <>
              <div className="break-words font-medium leading-tight">{authorLabel}</div>
              {date ? (
                <div className="mt-0.5 text-xs leading-tight text-muted-foreground">
                  {date.relative} ({date.absolute})
                </div>
              ) : null}
            </>
          ) : (
            <div className="font-mono text-xs leading-tight text-muted-foreground">{shortSha}</div>
          )}
        </div>
      </div>
      <div className="mt-2 whitespace-pre-wrap break-words font-medium leading-snug">{subject}</div>
      {body ? (
        <div className="mt-1.5 whitespace-pre-wrap break-words leading-snug text-muted-foreground">
          {body}
        </div>
      ) : null}
      {detailed ? (
        <div className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-tight">
          <span className="text-muted-foreground">{filesChangedLabel}</span>
          <span className="font-medium text-success">{insertionsLabel}</span>
          <span className="font-medium text-destructive">{deletionsLabel}</span>
        </div>
      ) : null}
      {commit.githubUrl ? (
        <div
          className={cn(
            "mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/70",
            "pt-1.5 text-xs leading-tight text-muted-foreground",
          )}
        >
          <span className="font-mono text-foreground">{shortSha}</span>
          {commit.remoteName ? <span>{commit.remoteName}</span> : null}
          <span className="text-border">|</span>
          <button
            type="button"
            className="inline-flex items-center gap-1 rounded px-1 py-0.5 text-primary hover:bg-primary/10"
            onClick={() => commit.githubUrl && void openUrl(commit.githubUrl)}
          >
            <GitHubMarkIcon className="size-3" />
            {t("chat.composer.commitTooltipOpenGithub")}
          </button>
        </div>
      ) : detailed ? (
        <div
          className={cn(
            "mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-border/70",
            "pt-1.5 text-xs leading-tight text-muted-foreground",
          )}
        >
          <span className="font-mono text-foreground">{shortSha}</span>
          {commit.remoteName ? <span>{commit.remoteName}</span> : null}
        </div>
      ) : null}
    </div>,
    document.body,
  );
}

function PastedTextChip({
  reference,
  file,
}: {
  reference: PastedTextDisplayReference;
  file: PendingUploadedFile;
}) {
  const label = file.displayLabel || reference.label;
  const hasCounts =
    typeof file.displayCharCount === "number" &&
    Number.isFinite(file.displayCharCount) &&
    typeof file.displayLineCount === "number" &&
    Number.isFinite(file.displayLineCount);
  const chipText = hasCounts
    ? `${label} · ${formatPastedTextCount(file.displayCharCount ?? 0)} chars · ${formatPastedTextCount(file.displayLineCount ?? 0)} lines`
    : label;
  const Icon = getFileTypeIcon(file.relativePath || "pasted.txt", "file");

  return (
    <span title={file.relativePath} className={mentionChipClassName("pastedText")}>
      <Icon className="size-3 shrink-0 self-center" />
      {chipText}
    </span>
  );
}

function MentionChip({ reference }: { reference: FileMentionReference }) {
  const Icon = getFileTypeIcon(reference.path, reference.kind);
  return (
    <span
      title={fileMentionTitle(reference)}
      className={mentionChipClassName(reference.kind === "dir" ? "dir" : "file")}
    >
      <Icon className="size-3 shrink-0 self-center" />
      {fileMentionDisplayName(reference)}
    </span>
  );
}

function CodeRefMentionChip({ reference }: { reference: CodeMentionReference }) {
  const Icon = getFileTypeIcon(reference.path, "file");
  const lineLabel = codeMentionLineLabel(reference);
  return (
    <span title={codeMentionTitle(reference)} className={mentionChipClassName("codeRef")}>
      <Icon className="size-3 shrink-0 self-center" />
      <span>{`${codeMentionDisplayName(reference)}：${lineLabel}`}</span>
    </span>
  );
}

function ConversationMentionChip({ reference }: { reference: ConversationMentionReference }) {
  return (
    // 会话标题最长 240 字：chip 不换行，所以限宽在气泡内并省略，完整标题留在 title。
    <span
      title={reference.title}
      className={`${mentionChipClassName("conversation")} max-w-[calc(100%-0.25rem)]`}
    >
      <span className="min-w-0 truncate">{reference.title}</span>
    </span>
  );
}

/** A role the message names: the avatar comes from the current role table when it is there. */
function RoleMentionChip({ reference }: { reference: RoleMentionReference }) {
  const avatar = useComposerRoles().roles.find((role) => role.id === reference.id)?.avatar;
  return (
    <span
      title={reference.name}
      data-role-mention={reference.id}
      className={`${mentionChipClassName("role")} max-w-[calc(100%-0.25rem)] items-center`}
    >
      <RoleAvatar name={reference.name} avatar={avatar} size="sm" title="" className="size-3.5" />
      <span className="min-w-0 truncate">{`@${reference.name}`}</span>
    </span>
  );
}

function userMessageSegmentKey(part: UserMessageSegment, index: number) {
  if (part.type === "text") return `text:${index}:${part.value}`;
  if (part.type === "mention") {
    return `mention:${index}:${part.reference.kind}:${part.reference.path}`;
  }
  if (part.type === "skill") return `skill:${index}:${part.name}`;
  if (part.type === "command") return `command:${index}:${part.name}`;
  if (part.type === "app") {
    return `app:${index}:${part.app.bundleId ?? part.app.path ?? part.app.name}`;
  }
  if (part.type === "commit") return `commit:${index}:${part.commit.sha}:${part.commit.subject}`;
  if (part.type === "gitFile") {
    return `git-file:${index}:${part.file.commitSha}:${part.file.path}`;
  }
  if (part.type === "codeRef") {
    return `code-ref:${index}:${part.reference.path}:${part.reference.startLine}:${part.reference.endLine}`;
  }
  if (part.type === "conversation") {
    return `conversation:${index}:${part.reference.id}`;
  }
  if (part.type === "role") return `role:${index}:${part.reference.id}`;
  return `pasted-text:${index}:${part.file.relativePath}:${part.reference.raw}`;
}

function GitFileMentionChip({ file }: { file: GitFileDisplayReference }) {
  const normalized = normalizeGitFileDisplayReference(file);
  const fileName = normalized.path.split("/").pop() || normalized.path;
  const Icon = getFileTypeIcon(normalized.path, "file");
  const refLabel = normalized.refName || normalized.shortSha || normalized.commitSha.slice(0, 7);
  const title = `${normalized.path}\n${refLabel} (${normalized.shortSha || normalized.commitSha.slice(0, 7)})`;
  const openFile = useCallback(() => {
    if (normalized.githubUrl) {
      void openUrl(normalized.githubUrl);
    }
  }, [normalized.githubUrl]);

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: The chip conditionally exposes complete button semantics and keyboard activation only when a URL is available.
    <span
      title={title}
      role={normalized.githubUrl ? "button" : undefined}
      tabIndex={normalized.githubUrl ? 0 : undefined}
      className={mentionChipClassName("gitFile", { interactive: Boolean(normalized.githubUrl) })}
      onClick={openFile}
      onKeyDown={(event) => {
        if (!normalized.githubUrl || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        openFile();
      }}
    >
      <Icon className="size-3 shrink-0 self-center" />
      <span>{fileName}</span>
      <span className="max-w-32 truncate text-tiny opacity-70">@{refLabel}</span>
    </span>
  );
}

/**
 * 用户消息开头的输入框动作指令（/goal、/loop、/plan 等）。只认消息开头，和发送时
 * 的识别一致；句中的 /name 仍按 Skill 引用处理。
 */
function leadingCommandName(text: string): string | null {
  const match = /^\/([A-Za-z0-9_-]+)(?=\s|$)/.exec(text);
  if (!match) return null;
  const name = match[1].toLowerCase();
  return COMPOSER_ACTION_COMMAND_NAMES.includes(name) ? name : null;
}

/** 把消息开头的动作指令段从 Skill 标签（或纯文本）改成指令标签。 */
function withLeadingCommand(parts: UserMessageSegment[]): UserMessageSegment[] {
  const first = parts[0];
  if (first?.type === "skill") {
    const name = leadingCommandName(`/${first.name}`);
    return name ? [{ type: "command", name }, ...parts.slice(1)] : parts;
  }
  if (first?.type === "text") {
    const name = leadingCommandName(first.value);
    if (!name) return parts;
    const rest = first.value.slice(name.length + 1);
    return [
      { type: "command", name },
      ...(rest ? [{ type: "text" as const, value: rest }] : []),
      ...parts.slice(1),
    ];
  }
  return parts;
}

function CommandChip({ name }: { name: string }) {
  const { t } = useLocale();
  return (
    <span
      title={`${t("chat.mention.command")}: /${name}`}
      className={mentionChipClassName("command")}
    >
      <Terminal className="size-3 shrink-0 self-center" />/{name}
    </span>
  );
}

function SkillMentionChip({ name }: { name: string }) {
  return (
    <span title={`Skill: ${name}`} className={mentionChipClassName("skill")}>
      <SkillIcon className="size-3 shrink-0 self-center" />
      {name}
    </span>
  );
}

function AppMentionChip({ app }: { app: AppDisplayReference }) {
  // 图标来自进程级注册表（宿主拉到应用列表时登记）；订阅保证登记晚于
  // 气泡挂载时也能补上真实 logo。查不到（WebUI、应用已卸载）回退占位。
  const iconDataUrl = useAppMentionIcon(app);
  const identity = app.bundleId ?? app.path ?? "";
  return (
    <span
      title={identity ? `${app.name}\n${identity}` : app.name}
      className={mentionChipClassName("app")}
    >
      {iconDataUrl ? (
        <img
          src={iconDataUrl}
          alt=""
          draggable={false}
          className="size-3 shrink-0 self-center rounded-xs"
        />
      ) : (
        <AppWindow className="size-3 shrink-0 self-center" />
      )}
      {app.name}
    </span>
  );
}

function CommitMentionChip({
  commit,
  loadCommitDetails,
}: {
  commit: CommitDisplayReference;
  loadCommitDetails?: CommitDetailsLoader;
}) {
  const [resolvedCommit, setResolvedCommit] = useState(() =>
    normalizeCommitDisplayReference(commit),
  );
  const [detailsState, setDetailsState] = useState<"idle" | "loading" | "loaded" | "error">("idle");
  const [tooltipRect, setTooltipRect] = useState<DOMRect | null>(null);
  const closeTimerRef = useRef<number | null>(null);
  const label = resolvedCommit.shortSha || resolvedCommit.sha.slice(0, 7);

  // biome-ignore lint/correctness/useExhaustiveDependencies: stable commit identity fields reset asynchronously resolved details
  useEffect(() => {
    setResolvedCommit(normalizeCommitDisplayReference(commit));
    setDetailsState("idle");
  }, [commit.githubUrl, commit.sha, commit.shortSha, commit.subject]);

  const clearCloseTimer = useCallback(() => {
    if (closeTimerRef.current === null) return;
    window.clearTimeout(closeTimerRef.current);
    closeTimerRef.current = null;
  }, []);

  const maybeLoadCommitDetails = useCallback(() => {
    if (!loadCommitDetails || detailsState !== "idle") return;
    setDetailsState("loading");
    void loadCommitDetails(resolvedCommit)
      .then((details) => {
        if (!details) {
          setDetailsState("error");
          return;
        }
        setResolvedCommit((current) =>
          normalizeCommitDisplayReference({
            ...current,
            ...details,
            githubUrl: details.githubUrl || current.githubUrl,
          }),
        );
        setDetailsState("loaded");
      })
      .catch(() => {
        setDetailsState("error");
      });
  }, [detailsState, loadCommitDetails, resolvedCommit]);

  const showTooltip = useCallback(
    (target: HTMLElement) => {
      clearCloseTimer();
      setTooltipRect(target.getBoundingClientRect());
      maybeLoadCommitDetails();
    },
    [clearCloseTimer, maybeLoadCommitDetails],
  );

  const scheduleClose = useCallback(() => {
    clearCloseTimer();
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null;
      setTooltipRect(null);
    }, 120);
  }, [clearCloseTimer]);

  const openCommit = useCallback(() => {
    if (resolvedCommit.githubUrl) {
      void openUrl(resolvedCommit.githubUrl);
    }
  }, [resolvedCommit.githubUrl]);

  const handleMouseEnter = useCallback(
    (event: MouseEvent<HTMLSpanElement>) => showTooltip(event.currentTarget),
    [showTooltip],
  );
  const handleFocus = useCallback(
    (event: FocusEvent<HTMLSpanElement>) => showTooltip(event.currentTarget),
    [showTooltip],
  );

  useEffect(() => clearCloseTimer, [clearCloseTimer]);

  return (
    <>
      {/* biome-ignore lint/a11y/noStaticElementInteractions: The chip conditionally exposes complete button semantics and keyboard activation only when a URL is available. */}
      <span
        role={resolvedCommit.githubUrl ? "button" : undefined}
        tabIndex={resolvedCommit.githubUrl ? 0 : undefined}
        className={mentionChipClassName("commit", {
          interactive: Boolean(resolvedCommit.githubUrl),
        })}
        onClick={openCommit}
        onFocus={handleFocus}
        onBlur={scheduleClose}
        onKeyDown={(event) => {
          if (!resolvedCommit.githubUrl || (event.key !== "Enter" && event.key !== " ")) return;
          event.preventDefault();
          openCommit();
        }}
        onMouseEnter={handleMouseEnter}
        onMouseLeave={scheduleClose}
      >
        <GitHubMarkIcon className="size-3 shrink-0 self-center" />
        {label}
      </span>
      {tooltipRect ? (
        <CommitReferenceTooltip
          commit={resolvedCommit}
          rect={tooltipRect}
          onMouseEnter={clearCloseTimer}
          onMouseLeave={scheduleClose}
        />
      ) : null}
    </>
  );
}

// Memoized: tokenization scans the text char by char, so virtualizer
// remounts of long user rows should be the only time it runs.
export const UserMessageContent = memo(function UserMessageContent({
  text,
  pastedTextFiles = [],
  loadCommitDetails,
  legacyInlineFileMentions = false,
  namedRoleIds,
}: {
  text: string;
  pastedTextFiles?: PendingUploadedFile[];
  loadCommitDetails?: CommitDetailsLoader;
  legacyInlineFileMentions?: boolean;
  /** The roles the message named; other role tokens show as text. */
  namedRoleIds?: readonly string[];
}) {
  const normalizedText = useMemo(
    () => stripMarkdownCitationMarkers(normalizeLogicalLineEndings(text)),
    [text],
  );
  // A key, so a new array with the same IDs does not tokenize again.
  const namedRolesKey = namedRoleIds?.join("\n") ?? "";
  const parts = useMemo(
    () =>
      withLeadingCommand(
        tokenizeUserMessage(normalizedText, pastedTextFiles, {
          legacyInlineFileMentions,
          namedRoleIds: namedRolesKey ? namedRolesKey.split("\n") : [],
        }),
      ),
    [legacyInlineFileMentions, normalizedText, pastedTextFiles, namedRolesKey],
  );
  const hasChip = parts.some(
    (part) =>
      part.type === "mention" ||
      part.type === "skill" ||
      part.type === "command" ||
      part.type === "app" ||
      part.type === "commit" ||
      part.type === "gitFile" ||
      part.type === "codeRef" ||
      part.type === "conversation" ||
      part.type === "role" ||
      part.type === "pastedText",
  );
  const trailingNewlineAnchor = normalizedText.endsWith("\n") ? (
    <span aria-hidden="true" className={String.raw`before:content-['\200b']`} />
  ) : null;
  if (!hasChip) {
    // All text; a role token the message did not name reads as `@name`, not as its markup.
    return (
      <span className="chat-user-message-content" data-quote-source="user">
        {parts.map((part) => (part.type === "text" ? part.value : "")).join("")}
        {trailingNewlineAnchor}
      </span>
    );
  }

  return (
    <span className="chat-user-message-content" data-quote-source="user">
      {parts.map((part, idx) => {
        const key = userMessageSegmentKey(part, idx);
        if (part.type === "mention") {
          return <MentionChip key={key} reference={part.reference} />;
        }
        if (part.type === "command") {
          return <CommandChip key={key} name={part.name} />;
        }
        if (part.type === "skill") {
          return <SkillMentionChip key={key} name={part.name} />;
        }
        if (part.type === "app") {
          return <AppMentionChip key={key} app={part.app} />;
        }
        if (part.type === "commit") {
          return (
            <CommitMentionChip
              key={key}
              commit={part.commit}
              loadCommitDetails={loadCommitDetails}
            />
          );
        }
        if (part.type === "gitFile") {
          return <GitFileMentionChip key={key} file={part.file} />;
        }
        if (part.type === "codeRef") {
          return <CodeRefMentionChip key={key} reference={part.reference} />;
        }
        if (part.type === "conversation") {
          return <ConversationMentionChip key={key} reference={part.reference} />;
        }
        if (part.type === "role") {
          return <RoleMentionChip key={key} reference={part.reference} />;
        }
        if (part.type === "pastedText") {
          return <PastedTextChip key={key} reference={part.reference} file={part.file} />;
        }
        return <span key={key}>{part.value}</span>;
      })}
      {trailingNewlineAnchor}
    </span>
  );
});
