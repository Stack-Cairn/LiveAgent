import type {
  AssistantMessage,
  FileContent,
  ImageContent,
  Message,
  TextContent,
} from "@liveagent/app/lib/agentTypes";
import { setPendingRole } from "@liveagent/ui/lib/chat/composerRoles";
import {
  type HostedSearchBlock,
  normalizeHostedSearchBlock,
} from "@liveagent/ui/lib/chat/hostedSearch";
import { withMcpUiResourceDetails } from "@liveagent/ui/lib/chat/mcpApps";
import { withMcpElicitationDetails } from "@liveagent/ui/lib/chat/mcpElicitation";
import { taskResultDetails } from "@liveagent/ui/lib/chat/taskProgress";
import { withToolRunInfo } from "@liveagent/ui/lib/chat/toolRunInfo";
import { isKBrainErrorMessageId, readTurnErrorDetail } from "@liveagent/ui/lib/chat/turnError";
import { parseUserMessageContentWithUploads } from "@liveagent/ui/lib/chat/uploadedFiles";
import { capabilityAtLeast } from "@liveagent/ui/lib/kbrain/health";
import { readSessionRole } from "@liveagent/ui/lib/settings/roles";
import type { SidebarConversation, SidebarExternalRun } from "@liveagent/ui/lib/sidebar/types";
import {
  type ConversationViewState,
  getHistoryMessageContentHash,
  type HistoryMessageRef,
  type StoredContextSegment,
  type TranscriptSegmentSlice,
} from "../chat/conversation/conversationState";
import type {
  ChatHistoryListFilter,
  ChatHistoryListPage,
  ChatHistoryShareStatus,
  ChatHistorySummary,
  ChatHistoryWindowRecord,
  ConversationPersistenceCursor,
} from "../chat/history/chatHistory";
import { linkKBrainSubagentToolCalls } from "../subagents/kbrainSubagentStore";
import { kbrainMessageChildReports, kbrainSessionChildReports } from "./childReports";
import { childConversationRelation, clearChildConversation } from "./childSessionRelations";
import { createKBrainClient } from "./client";
import { historyErrorStatus, recoverLegacyHistory } from "./historyMigration";
import {
  clearKBrainSessionId,
  ensureKBrainConversationId,
  getKBrainConversationId,
  getKBrainSessionId,
  setKBrainSessionId,
} from "./mapping";
import { withNamedRoles } from "./namedRoles";
import {
  kbrainToolResultName,
  normalizeKBrainQuestionToolCall,
  questionResultDetails,
} from "./questions";
import { getConfiguredKBrainConnection } from "./runtimeConnection";
import { confirmKBrainMutation, hasKBrainMutationSync } from "./sessionSyncState";
import { displayImageResultDetails, kbrainToolImages } from "./toolImages";
import { contextToKBrainMessages } from "./turn";
import type {
  KBrainHistoryResponse,
  KBrainMessage,
  KBrainMessageRef,
  KBrainModelRef,
  KBrainSession,
  KBrainToolCall,
} from "./types";
import { restoredReplyContent } from "./unpersistedReply";
import { kbrainUsage } from "./usage";

const KBRAIN_API = "kbrain.agent.v1" as AssistantMessage["api"];

function baseUrl() {
  return getConfiguredKBrainConnection()?.baseUrl;
}

function client() {
  return createKBrainClient();
}

function epoch(value: string | number | undefined, fallback = Date.now()) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

function modelJson(model: KBrainModelRef) {
  return JSON.stringify({ customProviderId: model.provider, model: model.model });
}

function contentText(message: KBrainMessage) {
  return (message.content ?? [])
    .filter((block) => block.type === "text")
    .map((block) => block.text ?? "")
    .join("");
}

function userContent(
  message: KBrainMessage,
): string | (TextContent | ImageContent | FileContent)[] {
  const content: (TextContent | ImageContent | FileContent)[] = [];
  for (const block of message.content ?? []) {
    if (block.type === "text" && block.text) content.push({ type: "text", text: block.text });
    if (block.type === "image" && block.image_url && block.mime_type) {
      content.push({ type: "image", data: block.image_url, mimeType: block.mime_type });
    }
    if (block.type === "file" && block.file_url && block.mime_type) {
      content.push({
        type: "file",
        data: block.file_url,
        mimeType: block.mime_type,
        ...(block.filename ? { filename: block.filename } : {}),
      });
    }
  }
  return content.length === 1 && content[0]?.type === "text" ? content[0].text : content;
}

function historyStopReason(reason: string | undefined): AssistantMessage["stopReason"] {
  switch (reason) {
    case "cancelled":
    case "aborted":
      return "aborted";
    case "tool_use":
    case "toolUse":
      return "toolUse";
    case "length":
    case "error":
    case "deferred":
      return reason;
    default:
      return "stop";
  }
}

/** The structured failure detail and cancel reason a newer backend saves on a reply. */
function historyOutcome(
  message: KBrainMessage,
  failed: boolean,
): Pick<AssistantMessage, "errorDetail" | "cancelReason"> {
  const errorDetail = failed ? readTurnErrorDetail(message.error_detail) : undefined;
  const cancelReason = message.cancel_reason?.trim();
  return {
    ...(errorDetail ? { errorDetail } : {}),
    ...(cancelReason ? { cancelReason } : {}),
  };
}

function toHostedSearch(value: KBrainMessage["hosted_search"]): HostedSearchBlock[] {
  // 已落库的旧记录里 queries/sources 可能是 null，回读时同样归一化（#1069）。
  return (value ?? []).flatMap((search) => {
    const block = normalizeHostedSearchBlock(search);
    return block ? [block] : [];
  });
}

export const KBRAIN_ORIGIN_BACKGROUND = "background";
/** The task a parent conversation handed to a child session (its first message). */
const KBRAIN_ORIGIN_DELEGATED = "delegated";

// Legacy backends returned runtime notices without origin or identity. This
// fallback applies only to those unidentified, unauthored records. Identified
// history requires explicit provenance; users may quote any of these strings.
const LEGACY_BACKGROUND_NOTICE_PATTERNS = [
  /^\[process (?:mp|bash)-\d+ (?:completed|failed|cancelled|timed_out)(?: exit_code=-?\d+)?\][^\n]*\n\$ /,
  /^\[subagent [a-z0-9]+(?:-[a-z0-9]+)* (?:done|error|cancelled)\] /,
  /^\[subagent [a-z0-9]+(?:-[a-z0-9]+)*\] prepare subagent workspace/,
  /^\[wait wait-[a-z0-9]+(?:-[a-z0-9]+)* (?:done|timeout)\] /,
  /^\[wait wait-[a-z0-9]+(?:-[a-z0-9]+)*\] gave up: /,
  /^\[workflow run-[0-9a-f]+(?:-[0-9a-f]+)+ [a-z_]+\] /,
  // 目标续跑轮次、新上下文通知与输出上限续写提醒（0.107.18 及更早没有 origin）：
  // 都是后端写的固定文本，round/max 是后端的轮次计数。
  /^\[goal [1-9]\d*\/[1-9]\d*\] \S/,
  /^A new context window is active\. Continue the current task using the available workspace and tools\. The previous conversation was intentionally discarded\.(?:\n|$)/,
  /^<system-reminder>\nYour previous response was cut off because it reached the output token limit[ .]/,
];

function isLegacyBackgroundNotice(text: string): boolean {
  return LEGACY_BACKGROUND_NOTICE_PATTERNS.some((pattern) => pattern.test(text));
}

function isBackgroundNotice(message: KBrainMessage, text: string): boolean {
  if (message.origin === KBRAIN_ORIGIN_BACKGROUND) return true;
  // Legacy runtime notices had neither origin nor a message ID. An identified
  // user message may quote the same text and must retain its user semantics.
  return (
    !message.origin && !message.authored && !message.id?.trim() && isLegacyBackgroundNotice(text)
  );
}

function toMessage(
  message: KBrainMessage,
  index: number,
  cwd?: string,
  toolCall?: KBrainToolCall,
  taskRunId?: string,
): Message | null {
  const timestamp = epoch(message.created_at, 0);
  if (message.role === "user") {
    const content = userContent(message);
    const rawText =
      typeof content === "string"
        ? content
        : content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("");
    // 后端自己送来的通知（wait 结果、进程退出、后台任务报告）不是用户写的，
    // 标出来让对话按系统通知显示，而不是用户气泡。
    if (isBackgroundNotice(message, rawText)) {
      // Child session reports: only K-brain's child_reports field marks one, never the text.
      const childReports = kbrainMessageChildReports(message);
      return {
        role: "user",
        content,
        timestamp,
        ...(message.id ? { id: message.id } : {}),
        liveAgentBackgroundNotice: true,
        ...(childReports ? { liveAgentChildReports: childReports } : {}),
      } as Message;
    }
    if (message.origin === KBRAIN_ORIGIN_DELEGATED) {
      return {
        role: "user",
        content,
        timestamp,
        ...(message.id ? { id: message.id } : {}),
        liveAgentDelegatedTask: true,
      } as Message;
    }
    // K-brain 只存文本。带附件的消息落库时正文与附件指令拼在一起，历史回读
    // 要把它拆回去，否则界面会把整段指令当正文显示，附件卡片和粘贴 chip 都丢。
    const parsed = parseUserMessageContentWithUploads(rawText, cwd);
    if (parsed.parsed) {
      // content 保持原样（仍是给模型的完整文本），只补展示用元数据：正文给
      // 界面显示，附件列表给卡片/chip 与后续编辑重发、分支复用。
      const user = {
        role: "user",
        content,
        timestamp,
        ...(message.id ? { id: message.id } : {}),
        liveAgentDisplayContent: parsed.displayText,
        liveAgentAttachments: parsed.attachments,
      };
      return withNamedRoles(user, message.id) as Message;
    }
    const user = { role: "user", content, timestamp, ...(message.id ? { id: message.id } : {}) };
    return withNamedRoles(user, message.id) as Message;
  }
  if (message.role === "tool") {
    const converted = userContent(message);
    const textAndFiles = (
      typeof converted === "string" ? [{ type: "text" as const, text: converted }] : converted
    ).filter((part) => part.type !== "image");
    const output = textAndFiles
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
    const isError = message.stop_reason === "error" || message.stop_reason === "cancelled";
    const images = kbrainToolImages(message.content, output);
    const content = [...textAndFiles, ...images.content];
    const text = content
      .filter((part) => part.type === "text")
      .map((part) => part.text)
      .join("");
    return {
      role: "toolResult",
      toolCallId: message.tool_call_id || `kbrain-tool-${index}`,
      toolName: kbrainToolResultName(message.name),
      content,
      // 运行信息（退出码/超时/耗时）在历史里挂在 assistant 的 tool_calls[] 上。
      // MCP form elicitations of the call ride on the same tool_calls[] entry, and so does
      // its MCP App view (`mcp_apps_structured_content`; older backends keep none).
      details: withMcpUiResourceDetails(
        withMcpElicitationDetails(
          withToolRunInfo(
            message.name,
            questionResultDetails(
              message.name,
              text,
              toolCall?.arguments,
              isError,
              toolCall?.question_answers,
            ) ??
              taskResultDetails(
                message.name,
                toolCall?.arguments,
                { output: text, isError },
                taskRunId ?? "history",
                index,
              ) ??
              displayImageResultDetails(message.name, images.images, isError),
            toolCall,
          ),
          toolCall?.elicitations,
        ),
        isError ? undefined : toolCall?.ui_resource,
      ),
      isError,
      timestamp,
    };
  }
  if (message.role !== "assistant") return null;
  const content: AssistantMessage["content"] = [];
  // A run that failed before the model replied: the message text is the error.
  const failedBeforeReply = isKBrainErrorMessageId(message.id);
  const errorMessage = failedBeforeReply
    ? message.content?.find((block) => block.type === "text")?.text?.trim() || "K-brain run failed"
    : message.stop_reason === "error"
      ? message.error?.trim() || undefined
      : undefined;
  // Older backends drop what such a run streamed; this app session may still hold it.
  if (failedBeforeReply && message.id) {
    content.push(...(restoredReplyContent(message.id) ?? []));
  }
  for (const block of failedBeforeReply ? [] : (message.content ?? [])) {
    if (block.type === "text" && block.text) content.push({ type: "text", text: block.text });
    if (block.type === "thinking" && block.text)
      content.push({ type: "thinking", thinking: block.text });
  }
  content.push(...toHostedSearch(message.hosted_search));
  for (const call of message.tool_calls ?? []) {
    content.push(
      normalizeKBrainQuestionToolCall({
        type: "toolCall",
        id: call.id,
        name: call.name,
        arguments: (call.arguments ?? {}) as Record<string, unknown>,
      }),
    );
  }
  return {
    role: "assistant",
    content,
    api: KBRAIN_API,
    provider: message.provider || "kbrain",
    model: message.model || "unknown",
    responseId: message.id,
    ...(message.id ? { id: message.id } : {}),
    usage: kbrainUsage(message.usage),
    stopReason: errorMessage ? "error" : historyStopReason(message.stop_reason),
    ...(errorMessage ? { errorMessage } : {}),
    ...historyOutcome(message, Boolean(errorMessage)),
    timestamp,
  };
}

function taskMessages(session: KBrainSession, offset: number): Message[] {
  const messages: Message[] = [];
  const seen = new Set<string>();
  for (const task of session.tasks ?? []) {
    if (seen.has(task.id)) continue;
    seen.add(task.id);
    // Linked tasks show on the card of the real `subagent` call that started them.
    if (task.parent_tool_call_id) continue;
    const id = `kbrain-subagent:${task.id}`;
    const assistant = toMessage(
      {
        id,
        role: "assistant",
        model: task.model.model,
        provider: task.model.provider,
        created_at: task.updated_at ?? task.started_at,
        tool_calls: [
          {
            id,
            name: "subagent",
            arguments: {
              id: task.id,
              description: task.description,
              status: task.status,
              model: task.model,
              parent_id: task.parent_id,
            },
          },
        ],
      },
      offset + messages.length,
    );
    if (assistant) messages.push(assistant);
    if (["done", "completed", "error", "failed", "cancelled"].includes(task.status)) {
      messages.push({
        role: "toolResult",
        toolCallId: id,
        toolName: "subagent",
        content: [{ type: "text", text: task.error || task.report || task.status }],
        isError: !["done", "completed"].includes(task.status),
        timestamp: epoch(task.ended_at ?? task.updated_at, epoch(session.updated_at)),
      });
    }
  }
  return messages;
}

function attachTaskMessages(messages: Message[], tasks: Message[]): Message[] {
  let lastAssistant = -1;
  let lastUser = -1;
  for (const [index, message] of messages.entries()) {
    if (message.role === "assistant") lastAssistant = index;
    if (message.role === "user") lastUser = index;
  }
  if (lastAssistant < lastUser || lastAssistant < 0) return tasks;
  const assistant = messages[lastAssistant] as AssistantMessage;
  const knownCalls = new Set(
    messages.flatMap((message) =>
      message.role === "assistant"
        ? message.content.flatMap((block) => (block.type === "toolCall" ? [block.id] : []))
        : [],
    ),
  );
  const calls = tasks.flatMap((message) =>
    message.role === "assistant"
      ? message.content.filter((block) => block.type === "toolCall" && !knownCalls.has(block.id))
      : [],
  );
  const addedIds = new Set(calls.flatMap((block) => (block.type === "toolCall" ? [block.id] : [])));
  // Task metadata shares the final round so it cannot replace the parent's visible answer.
  messages[lastAssistant] = { ...assistant, content: [...calls, ...assistant.content] };
  return tasks.filter(
    (message) => message.role === "toolResult" && addedIds.has(message.toolCallId),
  );
}

export function summaryForSession(
  session: KBrainSession,
  conversationId: string,
): ChatHistorySummary {
  const createdAt = epoch(session.created_at);
  const parentSessionId = session.parent_session_id?.trim();
  // An unmapped parent has never been listed here; the row shows as a root until it is.
  const parentId = parentSessionId
    ? getKBrainConversationId(parentSessionId, baseUrl())
    : undefined;
  return {
    id: conversationId,
    title: session.title?.trim() || "K-brain session",
    providerId: session.model.provider,
    model: session.model.model,
    sessionId: session.id,
    cwd: session.cwd,
    selectedModelJson: modelJson(session.model),
    messageCount: session.total_message_count ?? session.message_count,
    createdAt,
    updatedAt: epoch(session.updated_at, createdAt),
    isPinned: session.pinned === true,
    isShared: session.shared === true,
    ...(session.archived === true ? { isArchived: true } : {}),
    ...(session.forked_from?.trim() ? { forkedFromSessionId: session.forked_from.trim() } : {}),
    ...(parentId ? { parentId } : {}),
    ...(session.origin === "user" || session.origin === "model" ? { origin: session.origin } : {}),
    ...(typeof session.depth === "number" && session.depth > 0 ? { depth: session.depth } : {}),
    // Always present so a cleared run replaces the previous summary's value.
    externalRun: externalRunOf(session),
    activeRun: activeRunOf(session),
    delegationState: delegationStateOf(session),
    ...kbrainSessionChildReports(session),
    // Only K-brain's own field marks a role; absent means none, and a role never changes.
    ...sessionRoleOf(session),
  };
}

function sessionRoleOf(session: Pick<KBrainSession, "role">): Pick<SidebarConversation, "role"> {
  const role = readSessionRole(session.role);
  return role ? { role } : {};
}

/** K-brain's delegation state; unknown values read as interrupted. */
function delegationStateOf(
  session: Pick<KBrainSession, "delegation">,
): SidebarConversation["delegationState"] {
  const state = session.delegation?.state;
  if (state === undefined) return undefined;
  const known = ["running", "finished", "reported"] as const;
  return known.find((value) => value === state) ?? "interrupted";
}

/** The turn K-brain runs in the session itself (capability model_child_sessions). */
function activeRunOf(session: Pick<KBrainSession, "active_run">): SidebarConversation["activeRun"] {
  const clientRequestId = session.active_run?.client_request_id?.trim();
  if (!clientRequestId) return undefined;
  return session.active_run?.awaiting_user
    ? { clientRequestId, awaitingUser: true }
    : { clientRequestId };
}

/** Another process's running turn; only K-brain with `session_external_runs` reports one. */
export function externalRunOf(
  session: Pick<KBrainSession, "external_run">,
): SidebarExternalRun | undefined {
  const run = session.external_run;
  const client = run?.client?.trim();
  if (!run || !client) return undefined;
  const startedAt = Date.parse(run.started_at);
  return { client, startedAt: Number.isFinite(startedAt) ? startedAt : 0 };
}

type ProjectionSnapshot = {
  revision: string;
  indices: Map<string, number>;
  taskMessageCount?: number;
};
const projections = new Map<string, ProjectionSnapshot>();

function backendIdFor(id: string): string {
  const backendId = getKBrainSessionId(id.trim(), baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${id}`);
  return backendId;
}

function revisionFor(session: KBrainSession): string {
  if (!session.revision) throw new Error("K-brain session has no history revision");
  return session.revision;
}

/** K-brain messages as chat messages; the subagent pane renders transcripts with it. */
export function convertMessages(
  messages: KBrainMessage[],
  offset = 0,
  cwd?: string,
  taskRunId?: string,
): Message[] {
  const toolCalls = new Map<string, KBrainToolCall>();
  for (const message of messages) {
    for (const call of message.tool_calls ?? []) toolCalls.set(call.id, call);
  }
  return messages.flatMap((message, index) => {
    const converted = toMessage(
      message,
      offset + index,
      cwd,
      message.role === "tool" ? toolCalls.get(message.tool_call_id ?? "") : undefined,
      taskRunId,
    );
    return converted ? [converted] : [];
  });
}

function historyWindow(
  localId: string,
  result: KBrainHistoryResponse,
  includeActive: boolean,
  newest: boolean,
  pendingEditId?: string,
): ChatHistoryWindowRecord {
  const session = result.session;
  if (!result.revision) throw new Error("K-brain history has no revision");
  if (includeActive && !result.active_messages) {
    throw new Error("K-brain history has no full active context");
  }
  const createdAt = epoch(session.created_at);
  const updatedAt = epoch(session.updated_at, createdAt);
  const segmentId = `kbrain:${session.id}`;
  const source = session.messages ?? [];
  const offsets = result.message_offsets ?? source.map((_, index) => result.oldest_offset + index);
  if (
    offsets.length !== source.length ||
    offsets.some(
      (offset, index) =>
        !Number.isSafeInteger(offset) || offset < 0 || (index > 0 && offset <= offsets[index - 1]),
    )
  ) {
    throw new Error("K-brain history message_offsets are invalid");
  }
  const toolCalls = new Map<string, KBrainToolCall>();
  for (const message of source) {
    for (const call of message.tool_calls ?? []) toolCalls.set(call.id, call);
  }
  // Follow-up / status / steer / cancel calls find their subagent's card and name.
  linkKBrainSubagentToolCalls(localId, toolCalls.values());
  const indexedMessages = source.flatMap((message, index) => {
    const offset = offsets[index];
    const converted = toMessage(
      message,
      offset,
      session.cwd,
      message.role === "tool" ? toolCalls.get(message.tool_call_id ?? "") : undefined,
      session.id,
    );
    return converted ? [{ message: converted, offset }] : [];
  });
  const taskOffset = (offsets.at(-1) ?? result.oldest_offset - 1) + 1;
  const tasks = taskMessages(session, taskOffset);
  const windowMessages = indexedMessages.map(({ message }) => message);
  const snapshotKey = `${baseUrl() ?? ""}:${localId}`;
  let snapshot = projections.get(snapshotKey);
  if (snapshot?.revision !== result.revision) {
    snapshot = { revision: result.revision, indices: new Map() };
    projections.set(snapshotKey, snapshot);
  }
  for (const { message, offset } of indexedMessages) {
    const id = (message as { id?: string }).id;
    if (id) snapshot.indices.set(id, offset);
  }
  const activeMessages = includeActive
    ? convertMessages(result.active_messages ?? [], 0, session.cwd, session.id)
    : [];
  if (pendingEditId) {
    for (const message of [...windowMessages, ...activeMessages]) {
      if (message.role === "user" && (message as { id?: string }).id === pendingEditId) {
        Object.assign(message, { kbrainEditPending: true });
      }
    }
  }
  const activeTasks = includeActive ? attachTaskMessages(activeMessages, tasks) : [];
  let projectedTasks: Message[] = [];
  if (newest) {
    projectedTasks = attachTaskMessages(windowMessages, tasks);
    for (const [index, message] of windowMessages.entries())
      indexedMessages[index].message = message;
    indexedMessages.push(
      ...projectedTasks.map((message, index) => ({ message, offset: taskOffset + index })),
    );
    windowMessages.push(...projectedTasks);
    snapshot.taskMessageCount = projectedTasks.length;
  }
  // Each slice is contiguous; gaps and filtered canonical rows retain their raw offsets.
  const segments: TranscriptSegmentSlice[] = [];
  for (const { message, offset } of indexedMessages) {
    const previous = segments.at(-1);
    if (previous && previous.startMessageIndex + previous.messages.length === offset) {
      previous.messages.push(message);
    } else {
      segments.push({
        segmentIndex: 0,
        segmentId,
        messages: [message],
        startMessageIndex: offset,
        createdAt,
        updatedAt,
      });
    }
  }
  const activeSegment: StoredContextSegment | undefined = includeActive
    ? {
        segmentIndex: 0,
        segmentId,
        messages: [...activeMessages, ...activeTasks],
        messageCount: activeMessages.length + activeTasks.length,
        createdAt,
        updatedAt,
      }
    : undefined;
  const totalMessageCount =
    result.total_message_count + (snapshot.taskMessageCount ?? tasks.length);
  return {
    conversation: { ...summaryForSession(session, localId), messageCount: totalMessageCount },
    meta: {
      schemaVersion: 3,
      systemPrompt:
        result.active_messages
          ?.filter((message) => message.role === "system" || message.role === "developer")
          .map(contentText)
          .join("\n\n") || undefined,
      activeSegmentIndex: 0,
      totalSegmentCount: 1,
      totalMessageCount,
    },
    segments,
    activeSegment,
    returnedMessageCount: windowMessages.length,
    oldestOffset: result.oldest_offset,
    hasMoreBefore: result.has_more_before,
    revision: result.revision,
    updatedAt,
  };
}

const ARCHIVE_CAPABILITY_TTL_MS = 60_000;
let archiveCapability: { baseUrl: string; at: number; value: Promise<boolean> } | undefined;

/** True when the connected K-brain can archive sessions (capability `session_archive`). */
export function supportsKBrainSessionArchive(): Promise<boolean> {
  const url = baseUrl() ?? "";
  const now = Date.now();
  if (
    archiveCapability &&
    archiveCapability.baseUrl === url &&
    now - archiveCapability.at < ARCHIVE_CAPABILITY_TTL_MS
  ) {
    return archiveCapability.value;
  }
  const value = client()
    .getCapabilities()
    .then((capabilities) => capabilityAtLeast({ capabilities }, "session_archive", 1));
  const entry = { baseUrl: url, at: now, value };
  archiveCapability = entry;
  // An unreachable backend is asked again next time instead of hiding archive for a minute.
  return value.catch(() => {
    if (archiveCapability === entry) archiveCapability = undefined;
    return false;
  });
}

/** Number of (unarchived) sessions; used for first-run detection and diagnostics. */
export async function countKBrainSessions(): Promise<number> {
  const result = await client().listSessions({ page: 1, pageSize: 1 });
  return result.total_count;
}

export async function listKBrainArchivedHistory(
  page: number,
  pageSize: number,
): Promise<ChatHistoryListPage> {
  const result = await client().listSessions({ page, pageSize, archived: "only" });
  return { items: summariesForPage(result.sessions), totalCount: result.total_count };
}

/**
 * Archives or unarchives a session. Archiving drops it from the synced list and
 * unarchiving brings it back, both through the normal change feed.
 */
export async function setKBrainHistoryArchived(id: string, archived: boolean): Promise<void> {
  const localId = id.trim();
  const backendId = getKBrainSessionId(localId, baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${localId}`);
  const session = await client().updateSession(backendId, { archived });
  if ((session.archived === true) !== archived) {
    throw new Error("K-brain did not apply the archive change; it may not support archiving");
  }
  await confirmKBrainMutation(backendId, session);
}

export async function listKBrainHistory(
  page: number,
  pageSize: number,
  filter?: ChatHistoryListFilter,
  shared?: boolean,
): Promise<ChatHistoryListPage> {
  const result = await client().listSessions({
    page,
    pageSize,
    cwd: filter?.cwd,
    cwdEmpty: filter?.cwdEmpty,
    shared,
  });
  return { items: summariesForPage(result.sessions), totalCount: result.total_count };
}

/** Maps every session of a page first, so a child listed before its parent resolves parentId. */
function summariesForPage(sessions: readonly KBrainSession[]): ChatHistorySummary[] {
  const ids = sessions.map((session) => {
    const localId = ensureKBrainConversationId(session.id, baseUrl());
    setKBrainSessionId(localId, session.id, baseUrl());
    return localId;
  });
  return sessions.map((session, index) => summaryForSession(session, ids[index]));
}

export async function getKBrainHistoryWindow(
  id: string,
  params: {
    maxMessages?: number;
    beforeOffset?: number;
    expectedRevision?: string;
    includeActive?: boolean;
  } = {},
): Promise<ChatHistoryWindowRecord> {
  const localId = id.trim();
  let backendId = getKBrainSessionId(localId, baseUrl());
  if (!backendId && (await recoverLegacyHistory(localId))) {
    backendId = getKBrainSessionId(localId, baseUrl());
  }
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${localId}`);
  const read = (sessionId: string) =>
    client().getHistory(sessionId, {
      maxMessages: params.maxMessages ?? 360,
      beforeOffset: params.beforeOffset,
      expectedRevision: params.expectedRevision,
      includeActive: params.includeActive ?? true,
    });
  let result: KBrainHistoryResponse;
  try {
    result = await read(backendId);
  } catch (error) {
    if (historyErrorStatus(error) !== 404 || !(await recoverLegacyHistory(localId))) throw error;
    backendId = getKBrainSessionId(localId, baseUrl()) ?? backendId;
    result = await read(backendId);
  }
  setKBrainSessionId(localId, result.session.id, baseUrl());
  if (params.expectedRevision !== undefined && result.revision !== params.expectedRevision) {
    throw new Error("K-brain history revision conflict");
  }
  return historyWindow(
    localId,
    result,
    params.includeActive ?? true,
    params.beforeOffset === undefined,
  );
}

function refPayload(ref: HistoryMessageRef): KBrainMessageRef {
  return {
    segment_index: ref.segmentIndex,
    message_index: ref.messageIndex,
    segment_id: ref.segmentId,
    message_id: ref.messageId,
    role: ref.role,
    content_hash: ref.contentHash,
  };
}

async function validateRef(id: string, ref: HistoryMessageRef, expectedRevision?: string) {
  const backendId = backendIdFor(id);
  const snapshot = projections.get(`${baseUrl() ?? ""}:${id.trim()}`);
  const current = await client().getSession(backendId);
  const revision = revisionFor(current);
  const expected = expectedRevision ?? snapshot?.revision;
  if (!expected || revision !== expected)
    throw new Error("K-brain history revision conflict; reload the conversation");
  const messages = convertMessages(current.messages ?? [], 0, current.cwd);
  const index = messages.findIndex((message) => (message as { id?: string }).id === ref.messageId);
  const message = messages[index];
  const projectedIndex =
    snapshot?.revision === expected ? snapshot.indices.get(ref.messageId) : undefined;
  if (
    ref.segmentIndex !== 0 ||
    ref.segmentId !== `kbrain:${backendId}` ||
    !message ||
    ref.role !== "user" ||
    message.role !== ref.role ||
    projectedIndex === undefined ||
    ref.messageIndex !== projectedIndex ||
    getHistoryMessageContentHash(message) !== ref.contentHash
  ) {
    throw new Error(
      "K-brain history message reference is stale or does not match the current projection",
    );
  }
  return { session: current, revision };
}

export async function setKBrainHistoryModel(
  id: string,
  selectedModelJson: string,
): Promise<ChatHistorySummary> {
  const localId = id.trim();
  const backendId = getKBrainSessionId(localId, baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${localId}`);
  let parsed: { customProviderId?: unknown; model?: unknown };
  try {
    parsed = JSON.parse(selectedModelJson) as { customProviderId?: unknown; model?: unknown };
  } catch {
    throw new Error("K-brain model selection is invalid");
  }
  if (
    !parsed ||
    typeof parsed.customProviderId !== "string" ||
    !parsed.customProviderId.trim() ||
    typeof parsed.model !== "string" ||
    !parsed.model.trim()
  )
    throw new Error("K-brain model selection is invalid");
  const session = await client().updateSession(backendId, {
    model: { provider: parsed.customProviderId, model: parsed.model },
  });
  setKBrainSessionId(localId, session.id, baseUrl());
  return summaryForSession(session, localId);
}

export async function renameKBrainHistory(id: string, title: string): Promise<ChatHistorySummary> {
  const localId = id.trim();
  const backendId = getKBrainSessionId(localId, baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${localId}`);
  const session = await client().updateSession(backendId, { title: title.trim() });
  return summaryForSession(
    (await confirmKBrainMutation(backendId, session, true)) ?? session,
    localId,
  );
}

export async function setKBrainHistoryPinned(
  id: string,
  pinned: boolean,
): Promise<ChatHistorySummary> {
  const localId = id.trim();
  const backendId = getKBrainSessionId(localId, baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${localId}`);
  const session = await client().updateSession(backendId, { pinned });
  return summaryForSession(
    (await confirmKBrainMutation(backendId, session, true)) ?? session,
    localId,
  );
}

export async function setKBrainHistoryCwd(id: string, cwd: string): Promise<ChatHistorySummary> {
  const localId = id.trim();
  const backendId = getKBrainSessionId(localId, baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${localId}`);
  const session = await client().updateSession(backendId, { cwd });
  return summaryForSession(
    (await confirmKBrainMutation(backendId, session, true)) ?? session,
    localId,
  );
}

export async function deleteKBrainHistory(id: string): Promise<void> {
  const localId = id.trim();
  const backendId = getKBrainSessionId(localId, baseUrl());
  // A role picked in an unsent draft goes with the draft.
  if (!backendId) setPendingRole(localId, null);
  if (!backendId && childConversationRelation(localId)) {
    // An unsent child draft has no K-brain session: abandon it locally.
    clearChildConversation(localId);
    return;
  }
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${localId}`);
  const result = await client().deleteSession(backendId);
  if (result.ok !== true) throw new Error("K-brain session deletion was not confirmed");
  const syncing = hasKBrainMutationSync();
  await confirmKBrainMutation(backendId, result);
  // The coordinator retains the alias until Gateway accepted the delete or
  // took over an authoritative resync. Legacy polling keeps its old cleanup.
  if (!syncing) clearKBrainSessionId(localId, baseUrl());
  projections.delete(`${baseUrl() ?? ""}:${localId}`);
}

export async function branchKBrainHistory(
  id: string,
  ref: HistoryMessageRef,
  title?: string,
): Promise<ChatHistorySummary> {
  const localId = id.trim();
  const backendId = getKBrainSessionId(localId, baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${localId}`);
  const current = await validateRef(localId, ref);
  const session = await client().branchSession(backendId, {
    message_ref: refPayload(ref),
    expected_revision: current.revision,
    ...(title === undefined ? {} : { title }),
  });
  const childId = ensureKBrainConversationId(session.id, baseUrl());
  setKBrainSessionId(childId, session.id, baseUrl());
  return summaryForSession(session, childId);
}

export async function editKBrainHistory(
  id: string,
  ref: HistoryMessageRef,
  replacementMessage: Message,
  expectedRevision: string,
  maxMessages: number,
): Promise<ChatHistoryWindowRecord> {
  if (!Number.isSafeInteger(maxMessages) || maxMessages < 1 || maxMessages > 10000)
    throw new Error("K-brain maxMessages must be between 1 and 10000");
  if (replacementMessage.role !== "user")
    throw new Error("K-brain replacement must be a user message");
  const localId = id.trim();
  const backendId = backendIdFor(localId);
  await validateRef(localId, ref, expectedRevision);
  const replacement = contextToKBrainMessages({ messages: [replacementMessage] })[0];
  if (!replacement) throw new Error("K-brain replacement is empty");
  const session = await client().editSession(backendId, {
    message_ref: refPayload(ref),
    replacement,
    expected_revision: expectedRevision,
  });
  const messages = session.messages ?? [];
  const pending = messages.at(-1);
  if (pending?.role !== "user" || !pending.id)
    throw new Error("K-brain edit response has no pending user message");
  const result = await client().getHistory(backendId, {
    maxMessages,
    expectedRevision: revisionFor(session),
    includeActive: true,
  });
  if (result.revision !== session.revision) throw new Error("K-brain history revision conflict");
  return historyWindow(localId, result, true, true, pending.id);
}

export async function getKBrainHistoryShare(id: string): Promise<ChatHistoryShareStatus> {
  const backendId = getKBrainSessionId(id.trim(), baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${id}`);
  const share = await client().getShare(backendId);
  return {
    conversationId: id.trim(),
    enabled: share.enabled,
    token: share.token,
    createdAt: epoch(share.created_at, 0),
    updatedAt: epoch(share.updated_at, 0),
    redactToolContent: share.redact_tool_content,
  };
}

export async function setKBrainHistoryShare(
  id: string,
  enabled: boolean,
  options?: { redactToolContent?: boolean },
): Promise<ChatHistoryShareStatus> {
  const backendId = getKBrainSessionId(id.trim(), baseUrl());
  if (!backendId) throw new Error(`K-brain session mapping not found for conversation ${id}`);
  const share = await client().setShare(backendId, {
    enabled,
    ...(options?.redactToolContent === undefined
      ? {}
      : { redact_tool_content: options.redactToolContent }),
  });
  return {
    conversationId: id.trim(),
    enabled: share.enabled,
    token: share.token,
    createdAt: epoch(share.created_at, 0),
    updatedAt: epoch(share.updated_at, 0),
    redactToolContent: share.redact_tool_content,
  };
}

export function getKBrainHistoryPersistenceCursor(
  state: ConversationViewState,
): ConversationPersistenceCursor {
  const active = state.segments[state.activeSegmentIndex];
  return {
    activeSegmentIndex: active?.segmentIndex ?? 0,
    activeSegmentId: active?.segmentId ?? "kbrain",
  };
}

export function resolveKBrainLocalId(backendId: string): string {
  return (
    getKBrainConversationId(backendId, baseUrl()) ??
    ensureKBrainConversationId(backendId, baseUrl())
  );
}

export type KBrainSharedHistory = {
  conversationId: string;
  title: string;
  messages: Message[];
  redactToolContent: boolean;
};

/**
 * Resolve a public share token against K-brain. The backend already applies the
 * share's redaction (tool results and tool calls are omitted), so the redaction
 * flag is derived from the projection instead of trusting a separate field.
 */
export async function resolveKBrainHistoryShare(token: string): Promise<KBrainSharedHistory> {
  const value = token.trim();
  if (!value) throw new Error("share token is required");
  const shared = await client().resolveShareToken(value);
  const source = Array.isArray(shared.messages) ? shared.messages : [];
  const redactToolContent = !source.some(
    (message) => message.role === "tool" || (message.tool_calls?.length ?? 0) > 0,
  );
  return {
    // Never mint a local alias for a token visitor; fall back to the backend id.
    conversationId:
      getKBrainConversationId(shared.conversation_id, baseUrl()) ?? shared.conversation_id,
    title: shared.title?.trim() || "K-brain session",
    messages: convertMessages(source),
    redactToolContent,
  };
}
