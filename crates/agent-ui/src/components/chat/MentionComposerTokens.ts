// Text tokens of the composer's skill, commit and git file chips, as the serialized draft
// carries them.

import {
  escapeMarkdownReferenceLabel,
  formatMarkdownReferenceDestination,
} from "@liveagent/ui/lib/chat/mentionReferences";
import type {
  MentionComposerCommitMention,
  MentionComposerGitFileMention,
  MentionComposerSkillMention,
} from "./MentionComposerModel";

export function formatSkillMentionToken(skill: Pick<MentionComposerSkillMention, "name">) {
  return `/${skill.name}`;
}

export function formatCommitMentionToken(
  commit: Pick<MentionComposerCommitMention, "sha" | "shortSha" | "subject" | "githubUrl">,
) {
  const shortSha = commit.shortSha || commit.sha.slice(0, 7);
  const subject = commit.subject.trim() || shortSha;
  const label = `commit ${shortSha}: ${subject}`;
  if (commit.githubUrl?.trim()) {
    return `[${escapeMarkdownReferenceLabel(label)}](${formatMarkdownReferenceDestination(commit.githubUrl.trim())})`;
  }
  return `${label} (${commit.sha})`;
}

export function formatGitFileMentionToken(
  file: Pick<
    MentionComposerGitFileMention,
    "path" | "commitSha" | "shortSha" | "refName" | "githubUrl"
  >,
) {
  const refLabel = file.refName || file.shortSha || file.commitSha.slice(0, 7);
  const label = `git file ${refLabel}: ${file.path}`;
  if (file.githubUrl?.trim()) {
    return `[${escapeMarkdownReferenceLabel(label)}](${formatMarkdownReferenceDestination(file.githubUrl.trim())})`;
  }
  return `${label} (${file.commitSha})`;
}
