import {
  readAskUserQuestionDeadline,
  retainRunningToolContent,
  submitAskUserQuestionAnswers,
  submitPlanDecision,
  useAskUserQuestionPending,
  usePendingToolApproval,
  usePermissionAutoResolved,
  usePlanDecisionState,
} from "@liveagent/adapters/assistantBubble";
import { AskUserQuestionCard } from "@liveagent/ui/components/chat/AskUserQuestionCard";
import { AssistantStatus } from "@liveagent/ui/components/chat/AssistantStatus";
import { FileChangeBadge } from "@liveagent/ui/components/chat/FileChangeBadge";
import { LazyCollapse } from "@liveagent/ui/components/chat/LazyCollapse";
import { PlanModeCard } from "@liveagent/ui/components/chat/PlanModeCard";
import { ToolScrollablePre, ToolSection } from "@liveagent/ui/components/chat/ToolSurfaces";
import { useLocale } from "@liveagent/ui/i18n/index";
import {
  ASK_USER_QUESTION_TOOL_NAME,
  type AskUserQuestionAnswer,
  parseAskUserQuestionResultDetails,
  readToolQuestionItems,
  sanitizeAskUserQuestionItems,
} from "@liveagent/ui/lib/chat/askUserQuestion";
import {
  deriveFileChangeStats,
  FILE_TOOL_TEXT_FIELDS,
  type ToolResultMessage,
  type ToolTraceItem,
  toolResultMessageToText,
} from "@liveagent/ui/lib/chat/assistantBubbleAdapter";
import {
  showChatFileLinkContextMenu,
  withChatFileLinkMenuIntent,
} from "@liveagent/ui/lib/chat/chatFileLinkContextMenuStore";
import type { ChatFileLink } from "@liveagent/ui/lib/chat/chatFileLinks";
import {
  EXIT_PLAN_MODE_TOOL_NAME,
  type PlanDecisionAnswer,
  parseExitPlanModeResultDetails,
  sanitizePlanMarkdown,
} from "@liveagent/ui/lib/chat/planMode";
import { hasSshManagerResultView } from "@liveagent/ui/lib/chat/sshManagerDisplay";
import { START_SESSION_TOOL_NAME } from "@liveagent/ui/lib/chat/startSession";
import {
  describeSubagentControlCall,
  isSubagentControlRowToolName,
  KBRAIN_SUBAGENT_FOLLOWUP_TOOL_NAME,
  subagentControlAction,
} from "@liveagent/ui/lib/chat/subagentControlTools";
import { isPermissionDeniedToolResult } from "@liveagent/ui/lib/chat/toolPermissionDenied";
import { cn } from "@liveagent/ui/lib/shared/utils";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronRight } from "../../IconSet";
import {
  areStableValuesEqual,
  type FileOperationDisplay,
  getBuiltinResultKind,
  getFileOperationDisplay,
  getShellSessionDisplayDetails,
  getSubagentInlineSummary,
  getToolActivityTitleKey,
  getToolDisplayName,
  getToolDisplayTitle,
  getToolMeta,
  isBuiltinShareToolName,
  isSubagentCardToolCall,
  KBRAIN_SUBAGENT_TOOL_NAME,
} from "./assistantBubbleUtils";
import { getConciseToolTarget } from "./conciseToolTarget";
import { useMcpServerLabel } from "./McpServerLabelsContext";
import { StartSessionToolCard } from "./StartSessionToolCard";
import { SubagentControlToolCall, SubagentToolCall } from "./SubagentToolCard";
import { ToolElicitations } from "./ToolElicitations";
import { ToolPermissionMarker } from "./ToolPermissionMarker";
import { ShellToolDisplay, ToolArgsDisplay, ToolResultDisplay } from "./ToolResultDisplay";
import { ToolSandboxedViews } from "./ToolSandboxedViews";
import { TruncatedPreviewText } from "./TruncatedPreviewText";

// 折叠摘要里行内命令的展示上限:远超任何实际窗口一行可容纳的字符数,视觉
// 省略仍由 CSS truncate 决定;仅防御超长单行命令(如内联脚本)把常驻 DOM
// 与原生 title 撑爆。完整命令在展开区可查看。
const INLINE_COMMAND_PREVIEW_MAX_CHARS = 600;
// Write/Edit 参数引用静止多久后视为流式结束，改算精确行级 diff。大于正常的
// 流式 flush 间隔（≤ 96ms），小到用户几乎察觉不到估算→精确的切换。
const FILE_CHANGE_ARGS_SETTLE_MS = 400;

function capInlineCommandPreview(text: string) {
  return text.length > INLINE_COMMAND_PREVIEW_MAX_CHARS
    ? `${text.slice(0, INLINE_COMMAND_PREVIEW_MAX_CHARS)}…`
    : text;
}

function FileOperationTarget({
  operation,
  actionLabel,
  onOpenFileLink,
}: {
  operation: FileOperationDisplay;
  actionLabel: string;
  onOpenFileLink?: (link: ChatFileLink) => void;
}) {
  const fileLink = operation.kind === "delete" ? null : operation.link;
  if (!fileLink || !onOpenFileLink) {
    return (
      <span className="min-w-0 flex-1 truncate" title={operation.path}>
        {operation.fileName}
      </span>
    );
  }

  return (
    <button
      type="button"
      data-chat-file-link=""
      className={cn(
        "min-w-0 flex-1 cursor-pointer",
        "truncate text-left underline decoration-foreground/20 underline-offset-3px transition-colors hover:text-foreground hover:decoration-foreground/45",
      )}
      title={operation.path}
      aria-label={`${actionLabel} ${operation.path}`}
      onClick={() => onOpenFileLink(withChatFileLinkMenuIntent(fileLink))}
      onContextMenu={(event) => showChatFileLinkContextMenu(event, fileLink)}
    >
      {operation.fileName}
    </button>
  );
}

function ToolCallItem({
  item,
  isRunning,
  readOnly = false,
  redactToolContent = false,
  compactChip = false,
  onOpenFileLink,
  subagentLabel,
}: {
  item: ToolTraceItem;
  isRunning?: boolean;
  readOnly?: boolean;
  redactToolContent?: boolean;
  compactChip?: boolean;
  onOpenFileLink?: (link: ChatFileLink) => void;
  /** The subagent a status / steer / cancel / follow-up call is about, when known. */
  subagentLabel?: string;
}) {
  const { t } = useLocale();
  const result = item.toolResult;
  const builtinResultKind = getBuiltinResultKind(result);
  const isBash = item.toolCall.name === "Bash";
  const isShellSessionControl =
    item.toolCall.name === "ProcessWait" || item.toolCall.name === "ProcessStop";
  const isShellSessionTool = isBash || isShellSessionControl;
  const shellSessionDetails = isShellSessionTool ? getShellSessionDisplayDetails(result) : null;
  const shellSessionStatus = shellSessionDetails?.status;
  const shellSessionFailed = shellSessionStatus === "failed" || shellSessionStatus === "timed_out";
  const displayIsRunning = Boolean(isRunning);
  // The user (or a policy) refused the call, so it never ran: no failure, no change.
  const permissionDenied = isPermissionDeniedToolResult(result);
  const isRedactedToolContent = redactToolContent && isBuiltinShareToolName(item.toolCall.name);
  const isAskUser = !isRedactedToolContent && item.toolCall.name === ASK_USER_QUESTION_TOOL_NAME;
  const askDetails = isAskUser ? parseAskUserQuestionResultDetails(result?.details) : null;
  // 参数生成完毕（桌面端仅在 onToolCall 后才发 tool_call 事件）才渲染卡片；
  // 对历史/降级数据再以 isRunning/result 兜底，绝不展示半截问题。
  const askSettled = isAskUser && (Boolean(isRunning) || Boolean(result));
  const askQuestions =
    isAskUser && askSettled
      ? askDetails && askDetails.questions.length > 0
        ? askDetails.questions
        : sanitizeAskUserQuestionItems(item.toolCall.arguments?.questions)
      : [];
  // 提问卡运行期强制展开等待作答；应答落定后自动收起。
  const shouldKeepAskOpen = !readOnly && isAskUser && (Boolean(isRunning) || !result);
  const shouldCloseAnsweredAsk = isAskUser && Boolean(result);
  // 截止时间、挂起状态和提交动作由宿主适配器提供，确保两端都使用各自的权威服务。
  // 工具调用先于提问登记到达（K-brain 的 AI 审查或审批门夹在中间），未登记时
  // 卡片不可作答，否则提交只会得到“提问未挂起”。
  const askPending = useAskUserQuestionPending(item.toolCall.id, item.toolCall.arguments);
  const askAnswerable = isAskUser && Boolean(isRunning) && !result && !readOnly && askPending;
  const askDeadlineAt = askAnswerable
    ? readAskUserQuestionDeadline(item.toolCall.id, item.toolCall.arguments)
    : undefined;
  const submitAskAnswers = useCallback(
    (answers: AskUserQuestionAnswer[]) => submitAskUserQuestionAnswers(item.toolCall.id, answers),
    [item.toolCall.id],
  );
  // ExitPlanMode 计划卡：分派方式同 AskUserQuestion(按工具名),details 优先、
  // 流式参数兜底。对话式范式:提交即结束本轮,待决/已批准状态由宿主适配器
  // 响应式提供(GUI 订阅登记表,WebUI 由参数标记),批准动作亦经适配器。
  const isPlanCard = !isRedactedToolContent && item.toolCall.name === EXIT_PLAN_MODE_TOOL_NAME;
  const planDetails = isPlanCard ? parseExitPlanModeResultDetails(result?.details) : null;
  const planMarkdown = isPlanCard
    ? (planDetails?.plan ?? sanitizePlanMarkdown(item.toolCall.arguments?.plan))
    : "";
  const planSettled = isPlanCard && (Boolean(isRunning) || Boolean(result));
  const planState = usePlanDecisionState(item.toolCall.id, item.toolCall.arguments);
  const submitPlanAnswer = useCallback(
    (answer: PlanDecisionAnswer) => submitPlanDecision(item.toolCall.id, answer),
    [item.toolCall.id],
  );
  // 工具审批由宿主适配器读取。审批发生在工具执行前，不能用 isRunning 作门。
  const pendingApproval = usePendingToolApproval(item.toolCall.id, item.toolCall.arguments);
  const isApprovalPending = !readOnly && !isRedactedToolContent && !result && pendingApproval;
  // 后端没有询问就放行(只读或已记住的规则)时,工具行带一个小标记说明原因。
  const permissionAutoResolved = usePermissionAutoResolved(
    item.toolCall.id,
    item.toolCall.arguments,
  );
  // 命令运行中收到输出（#975）就展开卡片显示实时输出；成功结束后再自动收起，
  // 失败时保持展开以便查看错误。用户手动开合过则不再干预。
  const hasLiveOutput = isBash && !result && Boolean(item.liveOutput);
  const shouldAutoOpen =
    !isRedactedToolContent &&
    (item.toolCall.name === "Image" ||
      builtinResultKind === "display_image" ||
      shouldKeepAskOpen ||
      hasLiveOutput);
  const [open, setOpen] = useState(readOnly || isRedactedToolContent ? false : shouldAutoOpen);
  const userInteractedRef = useRef(false);
  const liveAutoOpenedRef = useRef(false);
  const isSubagentCard = isSubagentCardToolCall(item.toolCall);
  const hasArgs = Object.keys(item.toolCall.arguments || {}).length > 0;
  const isStreamingFilePreviewTool = FILE_TOOL_TEXT_FIELDS[item.toolCall.name] !== undefined;
  const shouldShowArgs =
    !isRedactedToolContent &&
    !isAskUser &&
    !isPlanCard &&
    (!isSubagentCard || !result) &&
    (isStreamingFilePreviewTool ? !result : hasArgs);
  const isManagedProcess = item.toolCall.name === "ManagedProcess";
  const inlineCommand =
    !isRedactedToolContent &&
    (isBash || isManagedProcess) &&
    typeof item.toolCall.arguments?.command === "string"
      ? item.toolCall.arguments.command.trim()
      : "";
  // 行内目标取简短形式（命令首行去掉前导 cd、文件名、搜索模式、URL 主机+路径，
  // 约 48 列），窄窗口里 CSS truncate 仍按实际宽度出省略号（#444）。完整请求放进
  // 原生 title（留一个远超可视宽度的上限），简短形式丢了信息时展开区再展示参数。
  const conciseTarget =
    isRedactedToolContent ||
    isShellSessionControl ||
    isPlanCard ||
    isAskUser ||
    isSubagentCard ||
    (isBash && !inlineCommand)
      ? null
      : getConciseToolTarget(item);
  // status / steer / cancel / follow-up: "<verb> subagent <name>", then what came back.
  const subagentControl =
    isRedactedToolContent || !subagentControlAction(item.toolCall.name)
      ? null
      : describeSubagentControlCall(
          item.toolCall,
          result && { text: toolResultMessageToText(result), isError: Boolean(result.isError) },
          { running: displayIsRunning, label: subagentLabel },
          t,
        );
  const inlineTarget = isAskUser
    ? (askQuestions[0]?.prompt ?? "")
    : isSubagentCard
      ? getSubagentInlineSummary(item)
      : (subagentControl?.target ?? conciseTarget?.text ?? "");
  const inlineTargetTitle = capInlineCommandPreview(conciseTarget?.full ?? inlineTarget);
  // 流式 Edit 参数每个 delta 都会换新 arguments 引用并重派生统计；exact 行级
  // diff（Myers，上限 200K 字符）只在参数定稿后才算，流式期走行数估算，避免
  // 每帧全量 diff 卡主线程。isRunning 不能作定稿信号：两端都在 toolcall_start
  // 就标记 running，此时参数仍在流式。定稿判据：已有结果 / 卡在审批门（参数
  // 必然完整），或 arguments 引用静止超过一个短窗口（流式结束）。
  const isFileChangeTool = item.toolCall.name === "Write" || item.toolCall.name === "Edit";
  const fileChangeArgsDefinitive = Boolean(result) || isApprovalPending;
  const [quiescentArgs, setQuiescentArgs] = useState<unknown>(null);
  useEffect(() => {
    if (!isFileChangeTool || fileChangeArgsDefinitive) return;
    const args = item.toolCall.arguments;
    const timer = setTimeout(() => setQuiescentArgs(args), FILE_CHANGE_ARGS_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [fileChangeArgsDefinitive, isFileChangeTool, item.toolCall.arguments]);
  const fileChangeArgsFinal = fileChangeArgsDefinitive || quiescentArgs === item.toolCall.arguments;
  const fileChangeStats = useMemo(
    () =>
      isRedactedToolContent || permissionDenied
        ? undefined
        : deriveFileChangeStats(item.toolCall, { preferEstimate: !fileChangeArgsFinal }),
    [fileChangeArgsFinal, isRedactedToolContent, item.toolCall, permissionDenied],
  );
  const fileOperation = useMemo(() => getFileOperationDisplay(item), [item]);
  const mcpServerLabel = useMcpServerLabel(item.toolCall.name);
  const meta = getToolMeta(item.toolCall.name);
  const ToolIcon = meta.Icon;
  const activityPhase =
    result?.isError || shellSessionFailed
      ? "failed"
      : isRunning || !result
        ? "running"
        : "completed";
  const activityTitleKey = getToolActivityTitleKey(item.toolCall, activityPhase);
  const localizedActivityTitle = subagentControl
    ? subagentControl.title
    : activityTitleKey
      ? t(activityTitleKey)
      : null;
  const localizedFileOperationTitle = fileOperation
    ? t(`chat.tool.file.${fileOperation.kind}.${activityPhase}`)
    : null;
  const title = isAskUser
    ? { name: t("chat.tool.askUserTitle"), action: "" }
    : isPlanCard
      ? { name: t("chat.planMode.cardTitle"), action: "" }
      : isRedactedToolContent
        ? { name: getToolDisplayName(item.toolCall.name, mcpServerLabel), action: "" }
        : permissionDenied
          ? { name: t("chat.tool.denied"), action: "" }
          : localizedFileOperationTitle
            ? { name: localizedFileOperationTitle, action: "" }
            : localizedActivityTitle
              ? { name: localizedActivityTitle, action: "" }
              : getToolDisplayTitle(item.toolCall, mcpServerLabel);

  // Successful/running path-based file operations are deliberately a single
  // IDE link row. Failed operations retain the disclosure so the error stays
  // inspectable; Delete is concise but cannot link to a target that is gone.
  const simpleFileOperation =
    !isRedactedToolContent && fileOperation && !result?.isError ? fileOperation : null;

  const genericStatusLabel = isApprovalPending
    ? t("chat.toolApproval.waitingStatus")
    : isRunning
      ? isAskUser
        ? askQuestions.length > 0 && askPending
          ? t("chat.askUser.waiting")
          : t("chat.askUser.preparing")
        : isPlanCard
          ? t("chat.planMode.submitted")
          : t("chat.tool.running")
      : shellSessionStatus === "running"
        ? t("chat.tool.running")
        : shellSessionStatus === "cancelled"
          ? t("chat.tool.stopped")
          : shellSessionStatus === "completed"
            ? t("chat.tool.success")
            : shellSessionFailed
              ? t("chat.tool.failed")
              : result
                ? result.isError
                  ? t("chat.tool.failed")
                  : t("chat.tool.success")
                : t("chat.tool.waiting");

  const statusLabel = subagentControl?.outcome?.text ?? genericStatusLabel;

  const statusTextClass =
    (result?.isError && !permissionDenied) || shellSessionFailed || subagentControl?.outcome?.failed
      ? "text-destructive"
      : "text-foreground/45";

  const liveOutputSettledOk = Boolean(result) && !result?.isError && !shellSessionFailed;
  useEffect(() => {
    if (readOnly || isRedactedToolContent) return;
    if (userInteractedRef.current) return;
    if (shouldKeepAskOpen) {
      setOpen(true);
    } else if (shouldCloseAnsweredAsk) {
      setOpen(false);
    } else if (shouldAutoOpen) {
      if (hasLiveOutput) liveAutoOpenedRef.current = true;
      setOpen(true);
    } else if (liveAutoOpenedRef.current && liveOutputSettledOk) {
      liveAutoOpenedRef.current = false;
      setOpen(false);
    }
  }, [
    hasLiveOutput,
    isRedactedToolContent,
    liveOutputSettledOk,
    readOnly,
    shouldAutoOpen,
    shouldCloseAnsweredAsk,
    shouldKeepAskOpen,
  ]);

  const canExpand =
    !isRedactedToolContent &&
    !simpleFileOperation &&
    !isPlanCard &&
    (shouldShowArgs || Boolean(result) || (isAskUser && askQuestions.length > 0));
  const effectiveOpen = canExpand && open;
  const summaryTitleName = title.name;
  // A server label replaces the name key, so the raw tool name stays in the tooltip.
  const summaryTitleTooltip =
    mcpServerLabel && summaryTitleName !== item.toolCall.name ? item.toolCall.name : undefined;
  const compactChipText = simpleFileOperation ? "" : inlineTarget || title.action;
  // Inside a batch the row body skips the request arguments; when the concise
  // target dropped part of the request (a long command, a search path), show
  // them so nothing is left only in a tooltip.
  const showArgsInBody =
    !isShellSessionTool && shouldShowArgs && (!compactChip || Boolean(conciseTarget?.lossy));
  const summaryClassName = cn(
    "flex select-none items-center gap-1.5 text-left",
    compactChip
      ? "group/tool -mx-1.5 min-h-7 w-bleed-0p75rem rounded-lg px-1.5 py-1 transition-colors duration-150 hover:bg-foreground/[0.04]"
      : "min-h-7 w-full py-1",
    canExpand ? "cursor-pointer" : "cursor-default",
  );
  const summaryContent = simpleFileOperation ? (
    <>
      <ToolIcon className="size-3 shrink-0 text-foreground/45" />
      <span
        className={cn(
          "shrink-0 font-book text-foreground/62",
          compactChip ? "text-sm" : "text-sm",
          displayIsRunning && "animate-pulse",
        )}
      >
        {summaryTitleName}
      </span>
      <span
        className={cn(
          "inline-flex min-w-0 flex-1 items-center gap-2 font-mono text-foreground/52",
          compactChip ? "h-22px text-xs" : "text-xs",
        )}
      >
        <FileOperationTarget
          operation={simpleFileOperation}
          actionLabel={summaryTitleName}
          onOpenFileLink={onOpenFileLink}
        />
        {fileChangeStats ? (
          <FileChangeBadge
            added={fileChangeStats.added}
            removed={fileChangeStats.removed}
            className={compactChip ? "gap-1" : undefined}
          />
        ) : null}
      </span>
      <ToolPermissionMarker marker={permissionAutoResolved} />
    </>
  ) : compactChip ? (
    <>
      {/* 宽度锁在图标列的 12px 上（高度仍留 14px 呼吸感），否则悬停切换用的
          居中盒会把图标整体右推 1px，和同组里的简单文件操作行错开。 */}
      <span className="relative flex h-3.5 w-3 shrink-0 items-center justify-center text-foreground/45">
        <ToolIcon className="size-3 transition-opacity duration-150 group-hover/tool:opacity-0 group-focus-within/tool:opacity-0" />
        {canExpand ? (
          <ChevronRight
            className={cn(
              "absolute size-3 opacity-0 transition-[opacity,transform] duration-150 group-hover/tool:opacity-100 group-focus-within/tool:opacity-100",
              effectiveOpen ? "rotate-90" : "",
            )}
          />
        ) : null}
      </span>

      <span className="shrink-0 text-sm font-book text-foreground/62" title={summaryTitleTooltip}>
        {summaryTitleName}
      </span>

      {compactChipText || fileChangeStats ? (
        <span
          className={cn(
            "inline-flex h-22px min-w-0 flex-1 items-center gap-2",
            "font-mono text-xs text-foreground/48",
          )}
        >
          {compactChipText ? (
            <span className="min-w-0 flex-1 truncate" title={inlineTargetTitle || undefined}>
              {compactChipText}
            </span>
          ) : null}
          {fileChangeStats ? (
            <FileChangeBadge
              added={fileChangeStats.added}
              removed={fileChangeStats.removed}
              className="gap-1"
            />
          ) : null}
        </span>
      ) : (
        <span className="min-w-0 flex-1" />
      )}

      <ToolPermissionMarker marker={permissionAutoResolved} />
      {displayIsRunning ||
      (result?.isError && !permissionDenied) ||
      shellSessionFailed ||
      subagentControl?.outcome ? (
        <span className={cn("shrink-0 text-tiny", statusTextClass)}>{statusLabel}</span>
      ) : null}
    </>
  ) : (
    <>
      <ToolIcon className="size-3 shrink-0 text-foreground/45 group-hover/tool:text-foreground/65" />

      {/* Tool name + inline summary on same line. Name and summary must stay in
          one inline context (shared baseline): centering them as separate flex
          boxes drifts up to ~1.5px per device with the resolved font metrics. */}
      <div className="flex min-w-0 flex-1 items-center gap-1.5">
        {/* Container carries the summary styling so the truncation ellipsis
            (styled per the block container) matches the summary text */}
        <div
          className="min-w-0 truncate font-mono text-xs leading-5 text-foreground/48"
          title={inlineTargetTitle || undefined}
        >
          <span
            className="font-sans text-sm font-book text-foreground/62 group-hover/tool:text-foreground/75"
            title={summaryTitleTooltip}
          >
            {summaryTitleName}
            {title.action ? (
              <span className="font-mono text-xs font-normal text-foreground/48">
                {" · "}
                {title.action}
              </span>
            ) : null}
          </span>

          {inlineTarget ? <span className="ml-1.5">{inlineTarget}</span> : null}
        </div>

        {fileChangeStats ? (
          <FileChangeBadge added={fileChangeStats.added} removed={fileChangeStats.removed} />
        ) : null}
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <ToolPermissionMarker marker={permissionAutoResolved} />
        {displayIsRunning ? (
          <AssistantStatus
            className="min-h-0 gap-1.5 text-xs text-foreground/45"
            iconClassName="size-3"
          >
            {statusLabel}
          </AssistantStatus>
        ) : permissionDenied ? null : (
          <span className={cn("text-xs", statusTextClass)}>{statusLabel}</span>
        )}
        {canExpand ? (
          <ChevronRight
            className={cn(
              "size-3 text-foreground/40 opacity-0 transition-[opacity,transform] duration-150 ease-out group-hover/tool:opacity-100 group-focus-within/tool:opacity-100",
              effectiveOpen ? "rotate-90" : "",
            )}
          />
        ) : null}
      </div>
    </>
  );
  const resultContent =
    result &&
    !isShellSessionTool &&
    (!isAskUser || !askDetails) &&
    (!isPlanCard || !planDetails) ? (
      <div className="space-y-1.5">
        <ToolResultDisplay item={item} result={result} readOnly={readOnly} />

        {(() => {
          const resultText = toolResultMessageToText(result);
          if (!/\S/.test(resultText)) return null;
          if (builtinResultKind && builtinResultKind !== "read_image") return null;
          // Exec output and SFTP transfers already render in full above.
          if (hasSshManagerResultView(item.toolCall.name, resultText, result.isError)) return null;

          if (readOnly) {
            return (
              <ToolScrollablePre className="max-h-56 bg-surface-subtle">
                <TruncatedPreviewText text={resultText} maxChars={6000} />
              </ToolScrollablePre>
            );
          }

          // Errors must be readable at a glance — never behind the
          // collapsed "view return" toggle.
          if (result.isError) {
            return (
              <ToolScrollablePre
                className={
                  permissionDenied
                    ? "max-h-56 bg-surface-subtle text-muted-foreground"
                    : "max-h-56 bg-destructive/10 text-destructive"
                }
              >
                <TruncatedPreviewText text={resultText} maxChars={6000} />
              </ToolScrollablePre>
            );
          }

          return (
            <details className="group/result">
              <summary
                className={cn(
                  "flex cursor-pointer select-none items-center gap-1 text-tiny text-muted-foreground/50",
                  "transition-colors duration-150 hover:text-foreground/60",
                )}
              >
                <ChevronRight className="size-2.5 transition-transform duration-200 group-open/result:rotate-90" />
                {t("chat.tool.viewReturn")}
              </summary>
              <ToolScrollablePre className="mt-1.5 max-h-56 bg-surface-subtle">
                <TruncatedPreviewText text={resultText} maxChars={6000} />
              </ToolScrollablePre>
            </details>
          );
        })()}
      </div>
    ) : null;
  const body = (
    <LazyCollapse
      open={effectiveOpen}
      retainWhileClosed={retainRunningToolContent && displayIsRunning}
    >
      {() => (
        <div
          className={cn(
            "pb-2 pt-1",
            compactChip
              ? "mb-1 space-y-1.5 border-l border-border/55 pl-3"
              : "space-y-3 border-l border-border/55 pl-3",
          )}
        >
          {isShellSessionTool ? <ShellToolDisplay item={item} result={result} /> : null}

          {showArgsInBody ? (
            <ToolSection
              label={isBash || inlineCommand ? t("chat.tool.command") : t("chat.tool.args")}
            >
              <ToolArgsDisplay item={item} />
            </ToolSection>
          ) : null}

          {isAskUser && askQuestions.length > 0 ? (
            <AskUserQuestionCard
              questions={askQuestions}
              answers={askDetails?.answers}
              cancelled={askDetails?.cancelled === true}
              timedOut={askDetails?.timedOut === true}
              interactive={askAnswerable}
              deadlineAt={askDeadlineAt}
              onSubmit={submitAskAnswers}
            />
          ) : null}

          {/* 提问卡/计划卡自带应答态展示；仅参数校验失败（无 details）时回落默认错误区。 */}
          {resultContent && compactChip ? (
            <div className="min-w-0 py-1 text-foreground/78 [&_.tool-text-scroll]:max-h-44 [&_.tool-text-scroll]:bg-foreground/[0.025]">
              {resultContent}
            </div>
          ) : resultContent ? (
            <ToolSection
              label={t("chat.tool.return")}
              trailing={
                result?.isError ? (
                  <span className="text-xs font-medium text-destructive">
                    {t("chat.tool.error")}
                  </span>
                ) : null
              }
            >
              {resultContent}
            </ToolSection>
          ) : null}
        </div>
      )}
    </LazyCollapse>
  );
  const containerClassName = "group/tool min-w-0 max-w-full";
  // MCP elicitation forms sit below the row, outside the collapse: a waiting form must stay
  // visible whether or not the call is expanded.
  // A question the running tool asks itself (SSHManager confirming a host key) sits there
  // too, while it is pending.
  const toolQuestions =
    !isAskUser && !isRedactedToolContent && !result && askPending
      ? readToolQuestionItems(item.toolCall.arguments)
      : [];
  const elicitations = isRedactedToolContent ? null : (
    <>
      {toolQuestions.length > 0 ? (
        <div className="py-1.5">
          <AskUserQuestionCard
            questions={toolQuestions}
            allowCustom={false}
            interactive={!readOnly}
            deadlineAt={
              readOnly
                ? undefined
                : readAskUserQuestionDeadline(item.toolCall.id, item.toolCall.arguments)
            }
            onSubmit={submitAskAnswers}
          />
        </div>
      ) : null}
      <ToolElicitations
        toolCallId={item.toolCall.id}
        args={item.toolCall.arguments}
        details={result?.details}
        canAnswer={!readOnly && !result}
      />
      {result ? (
        <ToolSandboxedViews
          toolCallId={item.toolCall.id}
          toolName={item.toolCall.name}
          args={item.toolCall.arguments}
          result={result}
        />
      ) : null}
    </>
  );

  // 计划卡直出(任务卡风格):不进折叠壳、无摘要行,整卡直接展示——
  // 卡片自带「实施计划」头部与状态,正文不限高(与消息正文同滚动上下文)。
  if (isPlanCard && planSettled && planMarkdown) {
    return (
      <div className={containerClassName}>
        <div className="py-1.5">
          <PlanModeCard
            plan={planMarkdown}
            approved={planState.approved || planDetails?.decision === "approve"}
            pending={planState.pending}
            readOnly={readOnly}
            onSubmit={submitPlanAnswer}
          />
        </div>
      </div>
    );
  }

  if (!canExpand) {
    return (
      <div className={containerClassName}>
        <div className={summaryClassName}>{summaryContent}</div>
        {elicitations}
      </div>
    );
  }

  return (
    <div className={containerClassName}>
      <button
        type="button"
        aria-expanded={effectiveOpen}
        className={summaryClassName}
        onClick={() => {
          userInteractedRef.current = true;
          setOpen((prev) => !prev);
        }}
      >
        {summaryContent}
      </button>
      {elicitations}
      {body}
    </div>
  );
}

function areToolResultsEqual(
  previous: ToolResultMessage | undefined,
  next: ToolResultMessage | undefined,
) {
  if (previous === next) {
    return true;
  }
  if (!previous || !next) {
    return previous === next;
  }

  return (
    previous.toolCallId === next.toolCallId &&
    previous.toolName === next.toolName &&
    previous.isError === next.isError &&
    areStableValuesEqual(previous.content, next.content) &&
    areStableValuesEqual(previous.details, next.details)
  );
}

export function areToolTraceItemsEqual(previous: ToolTraceItem, next: ToolTraceItem) {
  if (previous === next) {
    return true;
  }
  return (
    previous.toolCall.id === next.toolCall.id &&
    previous.toolCall.name === next.toolCall.name &&
    previous.liveOutput === next.liveOutput &&
    areStableValuesEqual(previous.toolCall.arguments, next.toolCall.arguments) &&
    areToolResultsEqual(previous.toolResult, next.toolResult)
  );
}

type ToolCallItemProps = Parameters<typeof ToolCallItem>[0];

// A K-brain `subagent` call (and a follow-up of one) is a subagent card when the host
// can link it; status / steer / cancel calls are rows named after their subagent.
// Shared (redacted) transcripts keep the plain row.
function ToolCallItemSwitch(props: ToolCallItemProps) {
  const { name, id } = props.item.toolCall;
  if (props.redactToolContent) return <ToolCallItem {...props} />;
  if (name === START_SESSION_TOOL_NAME) {
    return <StartSessionToolCard item={props.item} isRunning={Boolean(props.isRunning)} />;
  }
  if (name === KBRAIN_SUBAGENT_TOOL_NAME || name === KBRAIN_SUBAGENT_FOLLOWUP_TOOL_NAME) {
    const result = props.item.toolResult;
    const followup =
      name === KBRAIN_SUBAGENT_FOLLOWUP_TOOL_NAME
        ? { running: Boolean(props.isRunning) && !result, failed: Boolean(result?.isError) }
        : undefined;
    return (
      <SubagentToolCall
        toolCallId={id}
        fallback={<ToolCallItem {...props} />}
        {...(followup ? { followup } : {})}
      />
    );
  }
  if (isSubagentControlRowToolName(name)) {
    return (
      <SubagentControlToolCall
        toolCallId={id}
        render={(label) => <ToolCallItem {...props} subagentLabel={label} />}
      />
    );
  }
  return <ToolCallItem {...props} />;
}

export const MemoToolCallItem = memo(
  ToolCallItemSwitch,
  (previousProps, nextProps) =>
    previousProps.isRunning === nextProps.isRunning &&
    previousProps.readOnly === nextProps.readOnly &&
    previousProps.redactToolContent === nextProps.redactToolContent &&
    previousProps.compactChip === nextProps.compactChip &&
    previousProps.onOpenFileLink === nextProps.onOpenFileLink &&
    areToolTraceItemsEqual(previousProps.item, nextProps.item),
);
