// The composer's draft read from its editor: the segments in order, the serialized text, and
// the mentions of each kind the send paths read (role mentions name roles for the run).

import type { ComposerComment } from "@liveagent/ui/lib/chat/composerComments";
import type {
  CodeMentionReference,
  RoleMentionReference,
} from "@liveagent/ui/lib/chat/mentionReferences";
import {
  editorTextIsEmpty,
  normalizeSerializedText,
  serializeChildrenToSegments,
  serializeDraftSegments,
} from "./MentionComposerInternals";
import type {
  MentionComposerAppMention,
  MentionComposerCommitMention,
  MentionComposerConversationMention,
  MentionComposerDraft,
  MentionComposerDraftSegment,
  MentionComposerGitFileMention,
  MentionComposerLargePaste,
  MentionComposerSkillMention,
} from "./MentionComposerModel";

export function composerDraftFromEditor(
  el: HTMLElement | null,
  largePasteById: Map<string, MentionComposerLargePaste>,
  pendingComments: readonly ComposerComment[],
): MentionComposerDraft {
  if (!el) {
    return {
      segments: [],
      text: "",
      textWithoutLargePastes: "",
      largePastes: [],
      skillMentions: [],
      appMentions: [],
      commitMentions: [],
      gitFileMentions: [],
      conversationMentions: [],
      codeMentions: [],
      roleMentions: [],
      isEmpty: true,
    };
  }

  const segments: MentionComposerDraftSegment[] = [
    ...serializeChildrenToSegments(el, largePasteById),
    ...pendingComments.map((comment) => ({ type: "comment" as const, comment })),
  ];
  const largePastes: MentionComposerLargePaste[] = [];
  const skillMentions: MentionComposerSkillMention[] = [];
  const appMentions: MentionComposerAppMention[] = [];
  const commitMentions: MentionComposerCommitMention[] = [];
  const gitFileMentions: MentionComposerGitFileMention[] = [];
  const conversationMentions: MentionComposerConversationMention[] = [];
  const codeMentions: CodeMentionReference[] = [];
  const roleMentions: RoleMentionReference[] = [];
  for (const segment of segments) {
    if (segment.type === "largePaste") largePastes.push(segment.paste);
    else if (segment.type === "skillMention") skillMentions.push(segment.skill);
    else if (segment.type === "appMention") appMentions.push(segment.app);
    else if (segment.type === "commitMention") commitMentions.push(segment.commit);
    else if (segment.type === "gitFileMention") gitFileMentions.push(segment.file);
    else if (segment.type === "conversationMention")
      conversationMentions.push(segment.conversation);
    else if (segment.type === "codeMention") codeMentions.push(segment.reference);
    else if (segment.type === "roleMention") roleMentions.push(segment.role);
  }

  const text = normalizeSerializedText(serializeDraftSegments(segments));
  const textWithoutLargePastes = largePastes.length
    ? normalizeSerializedText(
        serializeDraftSegments(segments.filter((segment) => segment.type !== "largePaste")),
      )
    : text;
  return {
    segments,
    text,
    textWithoutLargePastes,
    largePastes,
    skillMentions,
    appMentions,
    commitMentions,
    gitFileMentions,
    conversationMentions,
    codeMentions,
    roleMentions,
    comments: pendingComments.slice(),
    isEmpty: editorTextIsEmpty(el) && pendingComments.length === 0,
  };
}
