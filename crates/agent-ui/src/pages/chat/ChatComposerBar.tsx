import {
  type ChatRuntimeControls,
  type CommandSafetyMode,
  type ComposerContextDisplayMode,
  type ExecutionMode,
  isAgentExecutionMode,
  type ProviderId,
  type ReasoningLevel,
  type SelectedModel,
  type SttProviderId,
} from "@liveagent/app/lib/settings";
import { CommandSafetyModeSelector } from "@liveagent/ui/components/chat/CommandSafetyModeSelector";
import { ComposerModelControls } from "@liveagent/ui/components/chat/ComposerModelControls";
import {
  ComposerRoleControl,
  useComposerRole,
} from "@liveagent/ui/components/chat/ComposerRoleControl";
import { ContextUsageRing } from "@liveagent/ui/components/chat/ContextUsageRing";
import { ClarifyPanel } from "@liveagent/ui/components/chat/clarify/ClarifyPanel";
import type {
  ClarifyContext,
  RunClarifyTurn,
} from "@liveagent/ui/components/chat/clarify/clarifyTypes";
import { useClarifySession } from "@liveagent/ui/components/chat/clarify/useClarifySession";
import { useComposerImageAnnotation } from "@liveagent/ui/components/chat/image-annotation/useComposerImageAnnotation";
import {
  MentionComposer,
  type MentionComposerApp,
  type MentionComposerConversation,
  type MentionComposerHandle,
  type MentionComposerSkill,
} from "@liveagent/ui/components/chat/MentionComposer";
import { GitBranchSelector } from "@liveagent/ui/components/git/GitBranchSelector";
import {
  ArrowUp,
  ChevronUp,
  Clock3,
  FolderOpen,
  Lightbulb,
  Loader2,
  Maximize2,
  Mic,
  Minimize2,
  Paperclip,
  Play,
  Plus,
  Square,
  SquarePen,
  Trash2,
  WandSparkles,
} from "@liveagent/ui/components/IconSet";
import { Button } from "@liveagent/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@liveagent/ui/components/ui/dropdown-menu";
import { LabelTooltip as RuntimeControlTooltip } from "@liveagent/ui/components/ui/label-tooltip";
import { ShortcutTooltip } from "@liveagent/ui/components/ui/shortcut-tooltip";
import { SwitchIndicator } from "@liveagent/ui/components/ui/switch";
import { toast } from "@liveagent/ui/components/ui/toast-manager";
import { useLocale } from "@liveagent/ui/i18n/index";
import { requestCheckpointRewindLatest } from "@liveagent/ui/lib/chat/checkpointRewind";
import type { ComposerCommandHost } from "@liveagent/ui/lib/chat/composerCommands";
import { measureComposerOverlay } from "@liveagent/ui/lib/chat/composerOverlayMetrics";
import {
  type ConversationReferenceInsertResult,
  getActiveConversationReferenceDrag,
  hasConversationReferenceDragPayload,
  readConversationReferenceDragPayload,
  registerConversationReferenceDropZone,
} from "@liveagent/ui/lib/chat/conversationReferenceDrag";
import type { ConversationMentionReference } from "@liveagent/ui/lib/chat/mentionReferences";
import { nextComposerPermissionMode } from "@liveagent/ui/lib/chat/permissionModes";
import { readSendShortcut } from "@liveagent/ui/lib/chat/sendShortcut";
import { useConversationMentions } from "@liveagent/ui/lib/chat/useConversationMentions";
import { useRoleMentions } from "@liveagent/ui/lib/chat/useRoleMentions";
import {
  clearActiveWorkspacePathDrag,
  getActiveWorkspacePathDrag,
  hasWorkspacePathDragPayload,
  readNativeWorkspacePathDragOver,
  readNativeWorkspacePathDrop,
  readWorkspacePathDragPayload,
  WORKSPACE_PATH_NATIVE_DRAG_LEAVE_EVENT,
  WORKSPACE_PATH_NATIVE_DRAG_OVER_EVENT,
  WORKSPACE_PATH_NATIVE_DROP_EVENT,
  type WorkspacePathDragPayload,
  workspacePathDragMatchesProject,
} from "@liveagent/ui/lib/chat/workspacePathDrag";
import type { GitClient } from "@liveagent/ui/lib/git/types";
import type { SharedModelOption } from "@liveagent/ui/lib/models/modelOptions";
import { cn } from "@liveagent/ui/lib/shared/utils";
import { formatShortcutLabel } from "@liveagent/ui/lib/shortcuts/shortcutKeys";
import type { SttTransport } from "@liveagent/ui/lib/stt/types";
import type { WorkspaceActivityClient } from "@liveagent/ui/lib/workspace-activity/types";
import {
  type MutableRefObject,
  memo,
  type DragEvent as ReactDragEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { useEscapeToStopRun } from "../../lib/chat/escapeStopRun";
import type { ReplacePendingUpload } from "../../lib/chat/uploadedFiles";
import type { UploadedImagePreviewLoader } from "../../lib/chat/uploadedImagePreview";
import type { PendingUploadedFile } from "../../lib/chat/uploadTypes";
import { useComposerShortcuts } from "../../lib/shortcuts/useComposerShortcuts";
import { draftHasClarifiableText, prefersReducedMotion } from "./chatComposerBarUtils";
import { PendingComposerAttachment } from "./PendingComposerAttachment";
import { useComposerStt } from "./useComposerStt";

export type ChatQueueTurnPreview = {
  id: string;
  previewText: string;
  fileCount: number;
};

const COMPOSER_EXPAND_ANIMATION_MS = 280;
const COMPOSER_EXPAND_EASING = "--ease-ui-curve-4";
const CONVERSATION_DROP_NOTICE_MS = 800;
const MODE_CYCLE_NOTICE_MS = 1500;

// 宿主未注入澄清执行器时的占位：clarifyEnabled=false 已把入口全部藏起，
// 该函数永远不会被真正调用；仅用于满足 useClarifySession 的非空签名。
const unavailableClarifyTurn: RunClarifyTurn = () =>
  Promise.reject(new Error("runClarifyTurn is not provided"));

/** 用量环实时读数订阅源（getContextUsageTokens 必须对同一底层状态返回稳定值）。 */
export type ContextUsageTokensSource = {
  subscribe: (listener: () => void) => () => void;
  getContextUsageTokens: () => number | undefined;
};

const noopSubscribe = () => () => {};

// 环的实时读数在独立小组件里订阅：流式期间每帧的读数变化只重渲染这枚
// SVG 环，不触发 ChatComposerBar/整页回流。
function ComposerContextUsageRing(props: {
  source?: ContextUsageTokensSource;
  totalTokens?: number;
  contextWindow?: number;
  disabled?: boolean;
  onConfirm?: (() => void) | (() => Promise<unknown>);
}) {
  const { source, totalTokens, contextWindow, disabled, onConfirm } = props;
  const readStatic = useCallback(() => totalTokens, [totalTokens]);
  const liveTokens = useSyncExternalStore(
    source?.subscribe ?? noopSubscribe,
    source?.getContextUsageTokens ?? readStatic,
    source?.getContextUsageTokens ?? readStatic,
  );
  return (
    <ContextUsageRing
      totalTokens={source ? liveTokens : totalTokens}
      contextWindow={contextWindow}
      disabled={disabled}
      onConfirm={onConfirm}
      // 环在 "ring" / "both" 展示模式下渲染（见 contextDisplayMode），必须 0% 起
      // 常显——"ring" 模式它是唯一占用读数，不再挂低占用隐藏门槛。
    />
  );
}

export type ChatComposerBarProps = {
  surface: "desktop" | "web";
  /** Web surface that owns the measured composer-height CSS variable. */
  overlayHeightOwnerRef?: RefObject<HTMLElement | null>;
  conversationId: string;
  composerRef: MutableRefObject<MentionComposerHandle | null>;
  isSending: boolean;
  isUploadingFiles: boolean;
  isInputDisabled: boolean;
  /**
   * Set while sending is impossible but typing is fine (e.g. the host is
   * reconnecting): the send button is disabled and announces this reason.
   */
  sendBlockedReason?: string | null;
  sttProvider?: SttProviderId | null;
  sttProviderConfigured?: boolean;
  sttTransport?: SttTransport;
  /** 当前会话身份；切换会话时取消进行中的语音识别。 */
  sttSessionKey?: string;
  /** STT 失败（麦克风不可用、连接超时等）上报给宿主以 toast 形式提示。 */
  onSttError?: (message: string) => void;
  /**
   * 只读视图（如轨迹页）挂起输入区：整体 display:none 但保持挂载，
   * 半打的草稿与队列状态在切回聊天页时原样恢复。
   */
  hidden?: boolean;
  inputPlaceholder: string;
  workdir: string;
  enabledSkills: MentionComposerSkill[];
  /** Earlier conversations available to the structured @ reference picker. */
  mentionableConversations?: MentionComposerConversation[];
  /** Searches all persisted conversations beyond the sidebar's loaded page. */
  searchMentionableConversations?: (query: string) => Promise<MentionComposerConversation[]>;
  /**
   * 后端能读取被引用的会话（K-brain capability conversation_references）。缺省 false：
   * “@ → 会话”、粘贴和拖入的会话引用都按不可用处理。
   */
  conversationReferencesSupported?: boolean;
  /** @ 弹层的应用候选（computer use 目标）；由宿主门控，缺省不显示。 */
  mentionApps?: MentionComposerApp[];
  /** “/”指令宿主；缺省时输入框只有 Skill 弹层，没有指令。 */
  commandHost?: ComposerCommandHost;
  executionMode: ExecutionMode;
  hasModels: boolean;
  currentModelLabel: string;
  modelOptions: SharedModelOption<ProviderId>[];
  selectedValue?: string;
  chatRuntimeControls: ChatRuntimeControls;
  /** 命令执行方式(ask/auto/sandbox/sandboxOffline);缺省不渲染选择器。 */
  commandSafetyMode?: CommandSafetyMode;
  onCommandSafetyModeChange?: (mode: CommandSafetyMode) => void;
  /**
   * Runs a Shift+Tab mode step. Background panes pass a guard that focuses the
   * pane instead, like their other controls; the step only runs through
   * `apply`, so its two settings change together or not at all.
   */
  guardModeCycle?: (apply: () => void) => void;
  reasoningOptions: ReasoningLevel[];
  thinkingAlwaysOn: boolean;
  gitClient?: GitClient | null;
  gitWriteEnabled?: boolean;
  gitDisabledMessage?: string;
  /** 当前会话上下文占用 token；与 contextWindow 齐备时显示用量环。 */
  contextUsageTokens?: number;
  /**
   * 可选的用量环实时订阅源：流式期间读数每帧都在变，经此订阅只重渲染环
   * 本身而不回流整页（GUI 用；WebUI 传静态 contextUsageTokens 即可）。
   * 提供时优先于 contextUsageTokens。
   */
  contextUsageTokensSource?: ContextUsageTokensSource;
  contextWindow?: number;
  /** 用量环确认后触发手动压缩；缺省时环为纯展示。 */
  onManualCompactConfirm?: (() => void) | (() => Promise<unknown>);
  /** 压缩进行中/请求在途时禁点用量环。 */
  manualCompactBlocked?: boolean;
  workspaceActivityClient?: WorkspaceActivityClient | null;
  /** 创建 worktree 成功后，把后端返回的路径与仓库身份加入侧边栏。 */
  onOpenWorktree?: (worktree: { path: string; repositoryPath: string; branch: string }) => void;
  onWorktreeRemoved?: (worktree: { path: string; repositoryPath: string; branch: string }) => void;
  onSend: () => void;
  onStop: () => void;
  onPrepareChatRuntime?: () => void;
  onComposerBusyChange: (isBusy: boolean) => void;
  onSelectModel: (selection: SelectedModel) => void;
  onSelectExecutionMode: (mode: "text" | "tools") => void;
  onOpenSettings: (
    section?: "providers" | "stt" | "systemTools" | "webSearch",
    providerId?: string,
  ) => void;
  onChatRuntimeControlsChange: (patch: Partial<ChatRuntimeControls>) => void;
  onPickReadableFiles: () => void;
  /** Select a folder to mount as a read-only project root. */
  onPickWorkspaceFolder: () => void;
  onPasteFiles: (files: File[]) => void;
  onLoadUploadedImagePreview?: UploadedImagePreviewLoader;
  /** Prompts previously sent in this conversation for ↑/↓ recall. */
  loadHistoryPrompts?: () => readonly string[];
  pendingUploadedFiles: PendingUploadedFile[];
  onRemovePendingUpload: (relativePath: string) => void;
  /**
   * Replaces a pending attachment (annotated image in, original back on
   * revert). When absent, image chips offer no "Annotate" action.
   */
  onReplacePendingUpload?: ReplacePendingUpload;
  /** 输入框上方的目标栏（/goal）；与指令队列上下排列。 */
  goalBar?: ReactNode;
  queuedTurns: ChatQueueTurnPreview[];
  queuePaused?: boolean;
  queueControlPending?: boolean;
  onQueuePausedChange?: (paused: boolean) => void;
  onRunQueuedTurnNow: (id: string) => void;
  onMoveQueuedTurnUp: (id: string) => void;
  onEditQueuedTurn: (id: string) => void;
  onRemoveQueuedTurn: (id: string) => void;
  /** 提示词澄清执行器：注入后在工具行渲染「澄清」按钮（GUI 已接；Web 见计划 2）。 */
  runClarifyTurn?: RunClarifyTurn;
  /** 澄清系统提示词附带的轻量工作区信息。 */
  clarifyContext?: ClarifyContext;
  onHeightChange?: (height: number) => void;
  /**
   * 卡片列中心相对输入区层中心的水平偏移（向右为正）。卡片列与正文同为居中，
   * 正常为 0；分屏等场景下仍按实测值平移，使居中锚定在输入区上方的控件与
   * 卡片、药丸对齐。仅 desktop 上报。
   */
  onCenterOffsetChange?: (offsetPx: number) => void;
  /** 当前会话任务进度（存在时渲染在审批栏和队列面板之上）。 */
  taskProgressBar?: ReactNode;
  /** 待审批时替换输入卡片的集中审批面板。 */
  approvalBar?: ReactNode;
  /** 文件拖入命中输入框时显示的局部反馈层。 */
  fileDropOverlay?: ReactNode;
  /**
   * 卡片正下方的会话统计状态栏插槽（docs/design/composer-context-stats-bar.md）。
   * 卡片与胶囊已为它压缩过高度预算，宿主未接线时不占位。
   */
  statsBar?: ReactNode;
  /**
   * 上下文占用的三档展示样式（settings.customSettings.composerContextDisplay，
   * docs/design/composer-context-stats-bar.md §4.7）。取舍在本组件内统一裁决：
   * "statsBar"（缺省）渲染 statsBar 插槽、不渲染用量环；"both" 状态栏与常显
   * 用量环同时渲染；"ring" 渲染常显用量环（0% 起，环是唯一读数）、statsBar
   * 插槽即使传入也不挂载。
   */
  contextDisplayMode?: ComposerContextDisplayMode;
  /**
   * 手机布局：输入框只留“+”、语音和发送，其余控件收进“+”展开的面板。
   * 面板在卡片内展开而不是弹出菜单，因为其中的控件自己就是弹出菜单。
   */
  collapseControls?: boolean;
};

/** One entry of the panel behind "+" (collapseControls). */
function PanelAction(props: {
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  /** Set for switches. */
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      disabled={props.disabled}
      aria-pressed={props.pressed}
      onClick={props.onClick}
      className={cn(
        "h-10 w-full min-w-0 justify-start gap-2 rounded-xl px-3 text-xs font-medium",
        props.pressed && "bg-info/10 text-info",
      )}
    >
      {props.icon}
      <span className="min-w-0 truncate">{props.label}</span>
    </Button>
  );
}

// The controls in the panel: full-width rows with their labels, also on a narrow card.
const PANEL_CONTROLS_CLASS = cn(
  "[&_.composer-model-trigger]:h-10! [&_.composer-model-trigger]:w-full! [&_.composer-model-trigger]:max-w-none!",
  "[&_.composer-model-trigger]:justify-start! [&_.composer-model-trigger]:gap-2! [&_.composer-model-trigger]:rounded-xl! [&_.composer-model-trigger]:px-3!",
  "[&_.composer-model-trigger>.truncate]:block! [&_.composer-model-trigger>svg:last-child]:ml-auto [&_.composer-model-trigger>svg:last-child]:block!",
);

export const ChatComposerBar = memo(function ChatComposerBar(props: ChatComposerBarProps) {
  const {
    surface,
    overlayHeightOwnerRef,
    conversationId,
    composerRef,
    isSending,
    isUploadingFiles,
    isInputDisabled,
    sttProvider = null,
    sttProviderConfigured,
    sttTransport,
    sttSessionKey,
    onSttError,
    hidden = false,
    inputPlaceholder,
    workdir,
    enabledSkills,
    mentionApps,
    commandHost,
    executionMode,
    hasModels,
    modelOptions,
    selectedValue,
    chatRuntimeControls,
    commandSafetyMode,
    onCommandSafetyModeChange,
    guardModeCycle,
    reasoningOptions,
    thinkingAlwaysOn,
    gitClient,
    gitWriteEnabled = true,
    gitDisabledMessage,
    contextUsageTokens,
    contextUsageTokensSource,
    contextWindow,
    onManualCompactConfirm,
    manualCompactBlocked,
    workspaceActivityClient,
    onOpenWorktree,
    onWorktreeRemoved,
    onSend,
    onStop,
    onPrepareChatRuntime,
    onComposerBusyChange,
    onSelectModel,
    onSelectExecutionMode,
    onOpenSettings,
    onChatRuntimeControlsChange,
    onPickReadableFiles,
    onPickWorkspaceFolder,
    onPasteFiles,
    onLoadUploadedImagePreview,
    loadHistoryPrompts,
    pendingUploadedFiles,
    onRemovePendingUpload,
    onReplacePendingUpload,
    goalBar,
    queuedTurns,
    queuePaused,
    queueControlPending,
    onQueuePausedChange,
    onRunQueuedTurnNow,
    onMoveQueuedTurnUp,
    onEditQueuedTurn,
    onRemoveQueuedTurn,
    runClarifyTurn,
    clarifyContext,
    onHeightChange,
    onCenterOffsetChange,
    taskProgressBar,
    approvalBar,
    fileDropOverlay,
    statsBar,
    contextDisplayMode,
    collapseControls = false,
  } = props;
  const { t } = useLocale();
  const { label: modelLabel, sendBlockedReason } = useComposerRole(props);
  const imageAnnotation = useComposerImageAnnotation({
    workdir,
    composerRef,
    imagePreviewLoader: onLoadUploadedImagePreview,
    onReplacePendingUpload,
  });
  const { forgetAnnotation } = imageAnnotation;
  const handleRemovePendingUpload = useCallback(
    (relativePath: string) => {
      forgetAnnotation(relativePath);
      onRemovePendingUpload(relativePath);
    },
    [forgetAnnotation, onRemovePendingUpload],
  );
  const [composerIsEmpty, setComposerIsEmpty] = useState(true);
  // 可澄清文本存在性：与 composerIsEmpty 分开跟踪——空态只看编辑器整体
  // （chip 文本也算非空），而澄清需要纯文本段。仅在事件里读草稿：
  // 编辑器 input（用户敲键/插删 chip）、空态翻转（程序化改稿兜底）与
  // 澄清按钮点击三处更新，渲染路径不读 DOM。
  const [composerHasClarifiableText, setComposerHasClarifiableText] = useState(false);
  const handleComposerEmptyChange = useCallback(
    (isEmpty: boolean) => {
      setComposerIsEmpty(isEmpty);
      setComposerHasClarifiableText(isEmpty ? false : draftHasClarifiableText(composerRef.current));
    },
    [composerRef],
  );
  const handleComposerInput = useCallback(() => {
    setComposerHasClarifiableText(draftHasClarifiableText(composerRef.current));
  }, [composerRef]);
  const handleSttConfigurationRequired = useCallback(() => {
    toast.warning(t("chat.stt.configurationIncompleteTitle"), {
      id: "stt-provider-configuration-incomplete",
      description: t("chat.stt.configurationIncompleteDescription"),
      duration: 8_000,
      action: {
        label: t("chat.stt.configureAction"),
        onClick: () => onOpenSettings("stt"),
      },
    });
  }, [onOpenSettings, t]);
  const stt = useComposerStt({
    composerRef,
    provider: sttProvider,
    providerConfigured: sttProviderConfigured,
    transport: sttTransport,
    disabled: isInputDisabled,
    sessionKey: sttSessionKey,
    hidden,
    onError: onSttError,
    onConfigurationRequired: handleSttConfigurationRequired,
    t,
  });
  const [isComposerExpanded, setIsComposerExpanded] = useState(false);
  const [composerHasOverflow, setComposerHasOverflow] = useState(false);
  const isComposerExpandedRef = useRef(false);
  const glassCardRef = useRef<HTMLDivElement | null>(null);
  const conversationDragDepthRef = useRef(0);
  const [conversationDropReference, setConversationDropReference] =
    useState<ConversationMentionReference | null>(null);
  const conversationDropNoticeCounterRef = useRef(0);
  const [conversationDropNotice, setConversationDropNotice] = useState<{
    result: Exclude<ConversationReferenceInsertResult, "inserted">;
    key: number;
  } | null>(null);
  const modeCycleNoticeCounterRef = useRef(0);
  const [modeCycleNotice, setModeCycleNotice] = useState<{ text: string; key: number } | null>(
    null,
  );
  const attachmentListRef = useRef<HTMLDivElement | null>(null);
  const previousPendingUploadCountRef = useRef(0);
  /** 切换瞬间记录的卡片旧高度，供 FLIP 动画用；消费后立即置空。 */
  const expandFromHeightRef = useRef<number | null>(null);
  const expandAnimationRef = useRef<Animation | null>(null);
  const scheduleHeightMeasureRef = useRef<(() => void) | null>(null);
  const scheduleComposerOverflowMeasureRef = useRef<(() => void) | null>(null);
  const composerLayerRef = useRef<HTMLDivElement | null>(null);
  const composerColumnRef = useRef<HTMLDivElement | null>(null);
  // 走 state 而非 ref：容器随 taskProgressBar 插槽挂载/卸载，测量 effect 要跟着重新观察它。
  const [taskProgressBarElement, setTaskProgressBarElement] = useState<HTMLDivElement | null>(null);
  const queueListRef = useRef<HTMLUListElement | null>(null);
  const queueHadTurnsRef = useRef(false);
  const [queueCollapsed, setQueueCollapsed] = useState(false);
  const [workspacePathDropState, setWorkspacePathDropState] = useState<"accept" | "blocked" | null>(
    null,
  );
  const isAgentMode = isAgentExecutionMode(executionMode);
  const uploadDisabled =
    isInputDisabled || stt.active || isUploadingFiles || !isAgentMode || !workdir;
  const conversationMentions = useConversationMentions(props, isAgentMode);
  const mentionRoles = useRoleMentions(conversationId, isAgentMode);
  const controlsDisabled = isInputDisabled || stt.active;
  // /model 无参数时打开模型弹层：开关在这里受控，宿主没提供 openModelPicker 时由本组件补上。
  const [modelPickerOpen, setModelPickerOpen] = useState(false);
  const [controlsOpen, setControlsOpen] = useState(false);
  // /model opens the picker without "+"; it needs its button on screen as an anchor.
  const showControls = !collapseControls || controlsOpen || modelPickerOpen;
  const pendingUploadCountRef = useRef(pendingUploadedFiles.length);
  pendingUploadCountRef.current = pendingUploadedFiles.length;
  const modelPickerAvailable = hasModels && !controlsDisabled;
  // 宿主没给的 /model 选择弹层与 /rewind 由这里按本输入框的会话补上。
  const effectiveCommandHost = useMemo(() => {
    if (!commandHost) return commandHost;
    const host: ComposerCommandHost = { ...commandHost };
    const sendTurn = commandHost.sendTurn;
    if (sendTurn && !commandHost.carriesComposerContext) {
      // 宿主发送时不带附件：有待上传文件就报错并保留草稿，不让附件被静默丢下。
      host.sendTurn = (text, command, options) => {
        if (pendingUploadCountRef.current > 0) {
          throw new Error(t("chat.commands.contextUnsupported"));
        }
        return sendTurn(text, command, options);
      };
    } else if (sendTurn) {
      // /goal 的轮次由后端按目标正文发起，不收附件。
      host.sendTurn = (text, command, options) => {
        if (command?.kind === "goal" && pendingUploadCountRef.current > 0) {
          throw new Error(t("chat.commands.contextUnsupported"));
        }
        return sendTurn(text, command, options);
      };
    }
    if (!host.openModelPicker && modelPickerAvailable) {
      host.openModelPicker = () => setModelPickerOpen(true);
    }
    if (!host.enablePlanMode && isAgentMode && !controlsDisabled) {
      host.enablePlanMode = () => onChatRuntimeControlsChange({ planModeEnabled: true });
    }
    if (!host.rewindLastTurn && isAgentMode && conversationId) {
      host.rewindLastTurn = () => {
        const outcome = requestCheckpointRewindLatest(conversationId);
        if (outcome === "none") throw new Error(t("chat.commands.rewindNone"));
        if (outcome === "busy") throw new Error(t("chat.commands.rewindBusy"));
      };
    }
    return host;
  }, [
    commandHost,
    conversationId,
    controlsDisabled,
    isAgentMode,
    modelPickerAvailable,
    onChatRuntimeControlsChange,
    t,
  ]);
  useComposerShortcuts({
    rootRef: composerLayerRef,
    enabled: !hidden,
    focusComposer: () => composerRef.current?.focus(),
    openModelPicker: modelPickerAvailable ? () => setModelPickerOpen(true) : undefined,
  });
  const canDropConversationReference = conversationMentions.enabled && !controlsDisabled && !hidden;
  // "+"菜单不只有上传:触发键只按最宽松的可用项禁用,各菜单项再按自身前置条件禁用。
  const composerAddMenuDisabled = isAgentMode ? controlsDisabled : uploadDisabled;
  const hasSendableDraft = !composerIsEmpty || pendingUploadedFiles.length > 0;
  const sendBlocked = Boolean(sendBlockedReason);
  const sendDisabled =
    isInputDisabled || sendBlocked || stt.active || isUploadingFiles || !hasSendableDraft;
  const canQueueDraftWhileSending = isSending && !sendDisabled;
  // The editor's send key; while a run streams this button stops it, as Esc does (below).
  const sendShortcutKeys = readSendShortcut() === "ctrlEnter" ? "Mod+Enter" : "Enter";
  const primaryActionTitle = canQueueDraftWhileSending
    ? t("chat.queue.addToQueue")
    : isSending
      ? t("chat.stopGeneration")
      : sendBlockedReason || t("chat.sendMessage");
  // Esc stops the run; open popups, the expanded composer and a pending
  // approval keep the key first (see escapeStopRun.ts for the precedence).
  useEscapeToStopRun({
    enabled: isSending && !hidden && approvalBar == null,
    onStop,
    anchorRef: composerLayerRef,
    composerInputRef: glassCardRef,
  });
  const uploadTooltip = isUploadingFiles
    ? t("chat.upload.uploading")
    : !isAgentMode
      ? t("chat.upload.onlyInTools")
      : !workdir
        ? t("chat.upload.requireWorkdir")
        : t("chat.upload.button");
  // 菜单触发键的提示:菜单可用而上传不可用时用泛化"添加"文案,上传专属限制
  // (需要工作目录等)只出现在上传菜单项自身的禁用态上。
  const addMenuTooltip =
    !composerAddMenuDisabled && uploadDisabled ? t("chat.upload.addSection") : uploadTooltip;
  const toggleQueueTooltip = queueCollapsed ? t("chat.queue.expand") : t("chat.queue.collapse");
  const toggleComposerExpandTooltip = isComposerExpanded
    ? t("chat.composer.collapse")
    : t("chat.composer.expand");

  const resolveWorkspacePathDropState = useCallback((): "accept" | "blocked" => {
    const payload = getActiveWorkspacePathDrag();
    return payload && !isInputDisabled && workspacePathDragMatchesProject(payload, workdir)
      ? "accept"
      : "blocked";
  }, [isInputDisabled, workdir]);

  const insertWorkspacePathMention = useCallback(
    (payload: WorkspacePathDragPayload) => {
      setWorkspacePathDropState(null);
      if (isInputDisabled || !workspacePathDragMatchesProject(payload, workdir)) return false;
      composerRef.current?.insertFileMention(payload.relativePath, payload.entryKind);
      composerRef.current?.focus();
      return true;
    },
    [composerRef, isInputDisabled, workdir],
  );

  const handleWorkspacePathDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!hasWorkspacePathDragPayload(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const state = resolveWorkspacePathDropState();
      event.dataTransfer.dropEffect = state === "accept" ? "copy" : "none";
      setWorkspacePathDropState(state);
    },
    [resolveWorkspacePathDropState],
  );

  const handleWorkspacePathDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!hasWorkspacePathDragPayload(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const payload = readWorkspacePathDragPayload(event.dataTransfer);
      clearActiveWorkspacePathDrag();
      if (payload) insertWorkspacePathMention(payload);
    },
    [insertWorkspacePathMention],
  );

  useEffect(() => {
    const target = glassCardRef.current;
    if (!target) return;
    const handleNativeWorkspacePathDragOver = (event: Event) => {
      const payload = readNativeWorkspacePathDragOver(event);
      if (!payload) return;
      event.preventDefault();
      event.stopPropagation();
      setWorkspacePathDropState(
        !isInputDisabled && workspacePathDragMatchesProject(payload, workdir)
          ? "accept"
          : "blocked",
      );
    };
    const handleNativeWorkspacePathDragLeave = (event: Event) => {
      if (event.type !== WORKSPACE_PATH_NATIVE_DRAG_LEAVE_EVENT) return;
      setWorkspacePathDropState(null);
    };
    const handleNativeWorkspacePathDrop = (event: Event) => {
      const payload = readNativeWorkspacePathDrop(event);
      if (!payload) return;
      event.preventDefault();
      event.stopPropagation();
      insertWorkspacePathMention(payload);
    };
    target.addEventListener(
      WORKSPACE_PATH_NATIVE_DRAG_OVER_EVENT,
      handleNativeWorkspacePathDragOver,
    );
    target.addEventListener(
      WORKSPACE_PATH_NATIVE_DRAG_LEAVE_EVENT,
      handleNativeWorkspacePathDragLeave,
    );
    target.addEventListener(WORKSPACE_PATH_NATIVE_DROP_EVENT, handleNativeWorkspacePathDrop);
    return () => {
      target.removeEventListener(
        WORKSPACE_PATH_NATIVE_DRAG_OVER_EVENT,
        handleNativeWorkspacePathDragOver,
      );
      target.removeEventListener(
        WORKSPACE_PATH_NATIVE_DRAG_LEAVE_EVENT,
        handleNativeWorkspacePathDragLeave,
      );
      target.removeEventListener(WORKSPACE_PATH_NATIVE_DROP_EVENT, handleNativeWorkspacePathDrop);
    };
  }, [insertWorkspacePathMention, isInputDisabled, workdir]);

  const showConversationDropNotice = useCallback((result: ConversationReferenceInsertResult) => {
    if (result === "inserted") {
      setConversationDropNotice(null);
      return;
    }
    conversationDropNoticeCounterRef.current += 1;
    setConversationDropNotice({ result, key: conversationDropNoticeCounterRef.current });
  }, []);

  const insertConversationReference = useCallback(
    (reference: ConversationMentionReference) => {
      const result: ConversationReferenceInsertResult = !canDropConversationReference
        ? "disabled"
        : reference.id.trim() === conversationId.trim()
          ? "self"
          : (composerRef.current?.insertConversationMention(reference) ?? "disabled");
      showConversationDropNotice(result);
      return result;
    },
    [canDropConversationReference, composerRef, conversationId, showConversationDropNotice],
  );

  const clearConversationDropState = useCallback(() => {
    conversationDragDepthRef.current = 0;
    setConversationDropReference(null);
  }, []);

  useEffect(() => {
    const card = glassCardRef.current;
    if (!card) return;
    return registerConversationReferenceDropZone(card, {
      conversationId,
      enabled: canDropConversationReference,
      onHover(reference, active) {
        if (active) setConversationDropNotice(null);
        setConversationDropReference(
          active && canDropConversationReference && reference.id !== conversationId
            ? reference
            : null,
        );
      },
      onDrop(reference) {
        const result = insertConversationReference(reference);
        clearConversationDropState();
        return result;
      },
    });
  }, [
    canDropConversationReference,
    clearConversationDropState,
    conversationId,
    insertConversationReference,
  ]);

  useEffect(() => {
    if (!conversationDropNotice) return;
    const timeout = window.setTimeout(
      () => setConversationDropNotice(null),
      CONVERSATION_DROP_NOTICE_MS,
    );
    return () => window.clearTimeout(timeout);
  }, [conversationDropNotice]);

  useEffect(() => {
    if (!modeCycleNotice) return;
    const timeout = window.setTimeout(() => setModeCycleNotice(null), MODE_CYCLE_NOTICE_MS);
    return () => window.clearTimeout(timeout);
  }, [modeCycleNotice]);

  // Shift+Tab in the editor. The mode is sent when a run starts, so a change
  // made while a turn runs applies from the next one.
  const canCycleMode =
    isAgentMode && !controlsDisabled && Boolean(commandSafetyMode && onCommandSafetyModeChange);
  // Queued turns keep the mode they were queued with (strictest wins when they
  // run), so with a queue the change only reaches new messages.
  const queueHoldsTurns = queuedTurns.length > 0;
  const handleCycleMode = useCallback(() => {
    if (!onCommandSafetyModeChange) return;
    const apply = () => {
      const planModeEnabled = Boolean(chatRuntimeControls.planModeEnabled);
      const next = nextComposerPermissionMode({ commandSafetyMode, planModeEnabled });
      if (next.commandSafetyMode !== commandSafetyMode) {
        onCommandSafetyModeChange(next.commandSafetyMode);
      }
      if (next.planModeEnabled !== planModeEnabled) {
        onChatRuntimeControlsChange({ planModeEnabled: next.planModeEnabled });
      }
      const label = t(
        next.shown === "plan"
          ? "chat.runtime.planMode"
          : next.shown === "autoEdit"
            ? "chat.safety.autoEdit"
            : "chat.safety.ask",
      );
      const when = queueHoldsTurns
        ? t("chat.safety.cycleNewMessages")
        : isSending
          ? t("chat.safety.cycleNextTurn")
          : null;
      modeCycleNoticeCounterRef.current += 1;
      setModeCycleNotice({
        text: when ? `${label} · ${when}` : label,
        key: modeCycleNoticeCounterRef.current,
      });
    };
    if (guardModeCycle) guardModeCycle(apply);
    else apply();
  }, [
    chatRuntimeControls.planModeEnabled,
    commandSafetyMode,
    guardModeCycle,
    isSending,
    onChatRuntimeControlsChange,
    onCommandSafetyModeChange,
    queueHoldsTurns,
    t,
  ]);

  const conversationDropNoticeText = conversationDropNotice
    ? conversationDropNotice.result === "self"
      ? t("chat.conversationReference.self")
      : conversationDropNotice.result === "duplicate"
        ? t("chat.conversationReference.duplicate")
        : conversationDropNotice.result === "limit"
          ? t("chat.conversationReference.limit")
          : conversationDropNotice.result === "invalid"
            ? t("chat.conversationReference.invalid")
            : t("chat.conversationReference.disabled")
    : null;

  const handleConversationDragEnter = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!hasConversationReferenceDragPayload(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
      conversationDragDepthRef.current += 1;
      const reference =
        readConversationReferenceDragPayload(event.dataTransfer) ??
        getActiveConversationReferenceDrag();
      if (canDropConversationReference && reference?.id !== conversationId) {
        setConversationDropReference(reference);
      }
    },
    [canDropConversationReference, conversationId],
  );

  const handleConversationDragOver = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasConversationReferenceDragPayload(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = "copy";
  }, []);

  const handleConversationDragLeave = useCallback((event: ReactDragEvent<HTMLDivElement>) => {
    if (!hasConversationReferenceDragPayload(event.dataTransfer)) return;
    event.preventDefault();
    event.stopPropagation();
    conversationDragDepthRef.current = Math.max(0, conversationDragDepthRef.current - 1);
    if (conversationDragDepthRef.current === 0) setConversationDropReference(null);
  }, []);

  const handleConversationDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (!hasConversationReferenceDragPayload(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const reference = readConversationReferenceDragPayload(event.dataTransfer);
      if (reference) {
        insertConversationReference(reference);
      } else {
        showConversationDropNotice("invalid");
      }
      clearConversationDropState();
    },
    [clearConversationDropState, insertConversationReference, showConversationDropNotice],
  );

  const handleComposerDragEnter = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (hasWorkspacePathDragPayload(event.dataTransfer)) {
        handleWorkspacePathDragOver(event);
        return;
      }
      handleConversationDragEnter(event);
    },
    [handleConversationDragEnter, handleWorkspacePathDragOver],
  );

  const handleComposerDragOver = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (hasWorkspacePathDragPayload(event.dataTransfer)) {
        handleWorkspacePathDragOver(event);
        return;
      }
      handleConversationDragOver(event);
    },
    [handleConversationDragOver, handleWorkspacePathDragOver],
  );

  const handleComposerDragLeave = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (hasWorkspacePathDragPayload(event.dataTransfer)) {
        if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
        setWorkspacePathDropState(null);
        return;
      }
      handleConversationDragLeave(event);
    },
    [handleConversationDragLeave],
  );

  const handleComposerDrop = useCallback(
    (event: ReactDragEvent<HTMLDivElement>) => {
      if (hasWorkspacePathDragPayload(event.dataTransfer)) {
        handleWorkspacePathDrop(event);
        return;
      }
      handleConversationDrop(event);
    },
    [handleConversationDrop, handleWorkspacePathDrop],
  );

  const toggleQueueCollapsed = useCallback(() => {
    setQueueCollapsed((current) => !current);
  }, []);

  useLayoutEffect(() => {
    const previousCount = previousPendingUploadCountRef.current;
    previousPendingUploadCountRef.current = pendingUploadedFiles.length;
    if (pendingUploadedFiles.length <= previousCount) return;

    const attachmentList = attachmentListRef.current;
    if (attachmentList) attachmentList.scrollLeft = attachmentList.scrollWidth;
  }, [pendingUploadedFiles.length]);

  // ref 与 state 同步更新：高度上报的 RO 回调可能先于 effect 执行，
  // 必须在布局变化前就能读到最新展开态。切换前记录卡片当前高度，
  // 布局翻转后由 FLIP effect 从旧高度平滑过渡到新高度。
  const setComposerExpanded = useCallback((next: boolean) => {
    if (next === isComposerExpandedRef.current) return;
    expandFromHeightRef.current = glassCardRef.current?.getBoundingClientRect().height ?? null;
    isComposerExpandedRef.current = next;
    setIsComposerExpanded(next);
  }, []);

  // FLIP：布局已按目标态落定，把卡片高度用 min/max 双钳制钉在动画值上，
  // 从旧高度平滑过渡到新高度。不能直接动 height——展开态卡片是 flex-1
  // (basis 0)，height 会被 flex 忽略；min/max 约束则两种布局都尊重。
  // biome-ignore lint/correctness/useExhaustiveDependencies(isComposerExpanded): 函数体不读它，但它正是"布局已翻转"的触发信号。
  useLayoutEffect(() => {
    const card = glassCardRef.current;
    const fromHeight = expandFromHeightRef.current;
    expandFromHeightRef.current = null;
    if (!card || fromHeight === null || typeof card.animate !== "function") return;
    if (prefersReducedMotion()) return;

    expandAnimationRef.current?.cancel();
    const toHeight = card.getBoundingClientRect().height;
    if (Math.abs(toHeight - fromHeight) < 1) return;

    const animation = card.animate(
      [
        { minHeight: `${fromHeight}px`, maxHeight: `${fromHeight}px` },
        { minHeight: `${toHeight}px`, maxHeight: `${toHeight}px` },
      ],
      {
        duration: COMPOSER_EXPAND_ANIMATION_MS,
        easing: getComputedStyle(card).getPropertyValue(COMPOSER_EXPAND_EASING).trim(),
      },
    );
    expandAnimationRef.current = animation;
    const clear = () => {
      if (expandAnimationRef.current === animation) {
        expandAnimationRef.current = null;
      }
      // 还原方向的高度上报在动画期间被冻结，落定后补测一次。
      scheduleHeightMeasureRef.current?.();
      scheduleComposerOverflowMeasureRef.current?.();
    };
    animation.onfinish = clear;
    animation.oncancel = clear;
  }, [isComposerExpanded]);

  useEffect(() => () => expandAnimationRef.current?.cancel(), []);

  // The approval bar replaces the composer while a tool waits. Once it is answered and
  // goes away, give the caret back (as Claude Code does) so the user can say what to do
  // next — only when the caret was on the bar: a bar that goes away while the user works
  // elsewhere (another pane, the settings over this page) must not pull it here.
  const showsApprovalBar = approvalBar != null;
  const showedApprovalBar = useRef(showsApprovalBar);
  const approvalSlotRef = useRef<HTMLDivElement | null>(null);
  const caretOnApproval = useRef(false);
  useEffect(() => {
    const slot = approvalSlotRef.current;
    if (!showsApprovalBar || !slot) return;
    // The bar focuses itself in its own mount effect, which runs before this one, so
    // start from where the caret is now; then follow it with native listeners (a focus
    // moved from inside an effect does not reach React's onFocus). A focused element
    // that is removed reports no next target, so only a move elsewhere clears the flag,
    // and a click elsewhere counts even when it lands on nothing focusable.
    caretOnApproval.current = slot.contains(document.activeElement);
    const onFocusIn = () => {
      caretOnApproval.current = true;
    };
    const onFocusOut = (event: FocusEvent) => {
      const next = event.relatedTarget as Node | null;
      if (next && !slot.contains(next)) caretOnApproval.current = false;
    };
    const onPointerDown = (event: PointerEvent) => {
      if (!slot.contains(event.target as Node | null)) caretOnApproval.current = false;
    };
    slot.addEventListener("focusin", onFocusIn);
    slot.addEventListener("focusout", onFocusOut);
    document.addEventListener("pointerdown", onPointerDown, true);
    return () => {
      slot.removeEventListener("focusin", onFocusIn);
      slot.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("pointerdown", onPointerDown, true);
    };
  }, [showsApprovalBar]);
  useEffect(() => {
    const wasShowing = showedApprovalBar.current;
    showedApprovalBar.current = showsApprovalBar;
    if (!wasShowing || showsApprovalBar) return;
    const hadCaret = caretOnApproval.current;
    caretOnApproval.current = false;
    const active = document.activeElement;
    if (hadCaret && (!active || active === document.body)) composerRef.current?.focus();
  }, [composerRef, showsApprovalBar]);

  const toggleComposerExpanded = useCallback(() => {
    setComposerExpanded(!isComposerExpandedRef.current);
    composerRef.current?.focus();
  }, [composerRef, setComposerExpanded]);

  // 澄清会话：面板即开即用，关闭即丢弃（设计文档：不持久化）。
  const [clarifyOpen, setClarifyOpen] = useState(false);
  const applyClarifyFinal = useCallback(
    (finalText: string) => {
      const composer = composerRef.current;
      if (!composer) return;
      // 只替换文本段：附件/提及 chips 原样保留（设计文档「终稿落框」）。
      // setDraft 按 segments 重建 DOM，stale 派生字段会被忽略。
      const draft = composer.getDraft();
      const preserved = draft.segments.filter((segment) => segment.type !== "text");
      // 终稿可能为空：此时不插入空文本段，只保留原附件/提及。
      composer.setDraft({
        ...draft,
        segments:
          finalText.trim().length > 0
            ? [{ type: "text", text: finalText }, ...preserved]
            : preserved,
      });
      setClarifyOpen(false);
      composer.focus();
    },
    [composerRef],
  );
  const clarifySession = useClarifySession(
    runClarifyTurn ?? unavailableClarifyTurn,
    clarifyContext,
    { onFinal: applyClarifyFinal },
  );
  const clarifyEnabled = Boolean(runClarifyTurn) && hasModels;
  // composerHasClarifiableText 在空态翻转时已被同步置 false，无需再叠 composerIsEmpty。
  const clarifyButtonDisabled = !clarifyEnabled || !composerHasClarifiableText;
  const handleClarifyToggle = useCallback(() => {
    if (!clarifyEnabled) return;
    if (clarifyOpen) {
      clarifySession.close();
      setClarifyOpen(false);
      return;
    }
    const composer = composerRef.current;
    const draftText = composer?.getDraft().textWithoutLargePastes.trim() || "";
    if (!draftText) {
      // 谓词失准的兜底（程序化改稿不发 input 事件）：点击时才发现无可澄清
      // 文本就把按钮翻成禁用并露出禁用 title，不静默吞掉这次点击。
      setComposerHasClarifiableText(false);
      return;
    }
    setClarifyOpen(true);
    clarifySession.start(draftText);
  }, [clarifyEnabled, clarifyOpen, composerRef, clarifySession.start, clarifySession.close]);

  // 切会话时丢弃进行中的澄清（组件按 conversationId 重挂载，保险起见也显式关）。
  // biome-ignore lint/correctness/useExhaustiveDependencies(conversationId): conversationId 是触发信号：effect 体不读它，但会话切换正是靠它重跑以丢弃进行中的澄清。
  useEffect(() => {
    clarifySession.close();
    setClarifyOpen(false);
  }, [conversationId, clarifySession.close]);

  /** 发送（含排队）后退出全高编辑态，让路给回复内容。 */
  const handleComposerSend = useCallback(() => {
    // 澄清进行中禁发：避免把半成品草稿发出去（设计文档「交互」）。
    if (clarifyOpen) return;
    // Enter must not clear a draft the host cannot deliver right now.
    if (sendBlockedReason) return;
    // 以已注册指令开头的草稿改走指令执行（发送按钮路径；Enter 在输入框内已拦截）。
    if (composerRef.current?.runCommandDraft()) return;
    setComposerExpanded(false);
    setControlsOpen(false);
    onSend();
  }, [clarifyOpen, composerRef, onSend, sendBlockedReason, setComposerExpanded]);

  useEffect(() => {
    const editor = glassCardRef.current?.querySelector<HTMLElement>(".mention-composer");
    if (!editor) return;

    let animationFrame: number | null = null;
    const measureOverflow = () => {
      animationFrame = null;
      // 展开态的编辑区拥有更大的视口，不能用它覆盖常规态的溢出结果；
      // 否则放大后按钮会立刻消失，用户将无法还原。
      if (isComposerExpandedRef.current || expandAnimationRef.current) return;
      const nextHasOverflow = editor.scrollHeight - editor.clientHeight > 1;
      setComposerHasOverflow((current) =>
        current === nextHasOverflow ? current : nextHasOverflow,
      );
    };
    const scheduleMeasure = () => {
      if (animationFrame !== null) return;
      animationFrame = window.requestAnimationFrame(measureOverflow);
    };

    scheduleComposerOverflowMeasureRef.current = scheduleMeasure;
    scheduleMeasure();
    editor.addEventListener("input", scheduleMeasure);
    window.addEventListener("resize", scheduleMeasure);

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleMeasure);
    resizeObserver?.observe(editor);
    const mutationObserver =
      typeof MutationObserver === "undefined" ? null : new MutationObserver(scheduleMeasure);
    mutationObserver?.observe(editor, {
      characterData: true,
      childList: true,
      subtree: true,
    });

    return () => {
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
      if (scheduleComposerOverflowMeasureRef.current === scheduleMeasure) {
        scheduleComposerOverflowMeasureRef.current = null;
      }
      editor.removeEventListener("input", scheduleMeasure);
      window.removeEventListener("resize", scheduleMeasure);
      resizeObserver?.disconnect();
      mutationObserver?.disconnect();
    };
  }, []);

  const showComposerExpandToggle = isComposerExpanded || composerHasOverflow;

  const addButtonClass = cn(
    "composer-toolbar-action relative inline-flex size-8 shrink-0 items-center justify-center",
    "rounded-full outline-hidden transition-colors",
    "hover:bg-muted/60 focus-visible:bg-muted/60 data-[popup-open]:bg-muted/60",
    "disabled:pointer-events-none disabled:opacity-40",
    pendingUploadedFiles.length > 0
      ? "text-info hover:text-info"
      : "text-muted-foreground hover:text-foreground",
  );
  const addButtonContent = (
    <>
      {isUploadingFiles ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <Plus
          className={cn(
            "size-4 transition-transform",
            collapseControls && showControls && "rotate-45",
          )}
        />
      )}
      {pendingUploadedFiles.length > 0 ? (
        <span
          aria-hidden
          className={cn(
            "absolute -right-0.5 -top-0.5 flex h-15px min-w-15px items-center justify-center",
            "rounded-full bg-info px-3px",
            "text-tiny font-semibold leading-none text-info-foreground shadow-ui-chatcomposerbar-41",
            "dark:shadow-ui-chatcomposerbar-42",
          )}
        >
          {pendingUploadedFiles.length}
        </span>
      ) : null}
    </>
  );
  const controlsId = useId();

  useEffect(() => {
    const hasQueuedTurns = queuedTurns.length > 0;
    if (hasQueuedTurns && !queueHadTurnsRef.current) {
      setQueueCollapsed(false);
    }
    queueHadTurnsRef.current = hasQueuedTurns;
  }, [queuedTurns.length]);

  useEffect(() => {
    const composerLayer = composerLayerRef.current;
    const chatFrame = overlayHeightOwnerRef?.current;
    if (!composerLayer) return;
    if (surface === "desktop" ? !onHeightChange && !onCenterOffsetChange : !chatFrame) return;

    let animationFrame: number | null = null;
    const measure = () => {
      animationFrame = null;
      // 全屏编辑及其过渡保留常规占位，收起动画结束后补测。
      if (isComposerExpandedRef.current || expandAnimationRef.current) return;
      const metrics = measureComposerOverlay({
        layer: composerLayer.getBoundingClientRect(),
        floating: taskProgressBarElement?.getBoundingClientRect(),
        column: composerColumnRef.current?.getBoundingClientRect(),
      });
      if (surface === "desktop") {
        onHeightChange?.(metrics.heightPx);
        onCenterOffsetChange?.(metrics.centerOffsetPx);
      } else {
        chatFrame?.style.setProperty(
          "--gateway-chat-composer-overlay-height",
          `${metrics.heightPx}px`,
        );
      }
    };
    const scheduleMeasure = () => {
      if (animationFrame !== null) return;
      animationFrame = window.requestAnimationFrame(measure);
    };
    scheduleHeightMeasureRef.current = scheduleMeasure;
    scheduleMeasure();

    const resizeObserver =
      typeof ResizeObserver === "undefined" ? null : new ResizeObserver(scheduleMeasure);
    resizeObserver?.observe(composerLayer);
    if (composerColumnRef.current) resizeObserver?.observe(composerColumnRef.current);
    // 任务胶囊绝对定位，出现和消失不改变输入区层的高度。
    if (taskProgressBarElement) resizeObserver?.observe(taskProgressBarElement);
    window.addEventListener("resize", scheduleMeasure);

    return () => {
      if (animationFrame !== null) window.cancelAnimationFrame(animationFrame);
      if (scheduleHeightMeasureRef.current === scheduleMeasure) {
        scheduleHeightMeasureRef.current = null;
      }
      resizeObserver?.disconnect();
      window.removeEventListener("resize", scheduleMeasure);
      if (surface === "desktop") {
        onHeightChange?.(0);
        onCenterOffsetChange?.(0);
      } else {
        chatFrame?.style.removeProperty("--gateway-chat-composer-overlay-height");
      }
    };
  }, [
    onHeightChange,
    onCenterOffsetChange,
    surface,
    taskProgressBarElement,
    overlayHeightOwnerRef,
  ]);

  return (
    <div
      ref={composerLayerRef}
      className={cn(
        surface === "desktop"
          ? cn(
              "pointer-events-none absolute inset-x-0 bottom-0 z-20 flex justify-center px-5",
              "pb-4",
            )
          : cn(
              "gateway-composer-layer pointer-events-none absolute inset-x-0 bottom-0 z-20 grid max-h-full",
              "grid-cols-[minmax(var(--gateway-chat-column-gutter,var(--spacing-16px)),1fr)_minmax(0,min(calc(var(--chat-transcript-content-width,var(--spacing-768px))-var(--spacing-40px)),100%))_minmax(var(--gateway-chat-column-gutter,var(--spacing-16px)),1fr)] pb-[var(--gateway-chat-composer-bottom,var(--spacing-16px))] max-640:pb-[var(--gateway-chat-composer-bottom,var(--spacing-12px))]",
            ),
        isComposerExpanded && (surface === "desktop" ? "top-14" : "top-0 pt-3"),
        hidden && "hidden",
      )}
    >
      {/* Start the opaque backing below the top corner radius so the card's
          rounded corners reveal the transcript. Keep the lower gutters and footer
          fully covered, with pointer events passing through to the transcript. */}
      <div
        aria-hidden
        data-composer-backing
        className={cn(
          "pointer-events-none absolute bottom-0 top-[calc(var(--radius)+var(--radius-16px))] bg-background",
          // Leave the native scrollbar gutter exposed beside the floating card.
          surface === "desktop" ? "inset-x-5" : "inset-x-0",
        )}
      />
      {/* The reading column is centered independently of the native scrollbar. */}
      <div
        ref={composerColumnRef}
        className={cn(
          surface === "desktop"
            ? "pointer-events-auto relative w-full max-w-transcript-gui"
            : cn(
                "gateway-chat-column pointer-events-auto relative col-[2] flex w-full min-w-0 max-h-full",
                "flex-col justify-end [&_[data-clarify-panel]]:min-h-0 [&_[data-clarify-panel]]:shrink",
              ),
          // justify-end：展开动画途中卡片被钳在中间高度时保持贴底，向上生长。
          isComposerExpanded && "flex min-h-0 flex-col justify-end",
        )}
      >
        {taskProgressBar ? (
          <div
            ref={setTaskProgressBarElement}
            className={cn(
              "pointer-events-none absolute inset-x-0 bottom-full z-40 mb-3 flex justify-center",
              "px-3",
            )}
          >
            {taskProgressBar}
          </div>
        ) : null}
        {goalBar || queuedTurns.length > 0 || queuePaused ? (
          <div className="relative z-30 mx-auto mb-minus-1px flex w-inset-1p5rem flex-col empty:hidden [&>[data-composer-goal-bar]+*]:rounded-t-none">
            {/* 目标栏与指令队列同在一个纵向容器里：上下排列，不互相覆盖，并一起计入输入区高度。
                goalBar 宿主没有目标时渲染为空，只有真正渲染出的目标栏才让下方队列去掉上圆角。 */}
            {goalBar}
            {queuedTurns.length > 0 || queuePaused ? (
              <div
                className={cn(
                  // 与目标栏同宽：每侧距输入框边缘 30px，底边落在 26px 圆角之外的平直段。
                  "mx-auto w-inset-2p25rem rounded-t-lg border border-b-0 border-glass-border/80 bg-glass/95",
                  "px-1.5 pb-1 pt-1",
                  "shadow-ui-clarifypanel-22 backdrop-blur-2xl backdrop-saturate-[165%]",
                  "dark:shadow-ui-clarifypanel-23",
                )}
              >
                <div className="flex min-w-0 items-center gap-1">
                  <button
                    type="button"
                    onClick={toggleQueueCollapsed}
                    title={toggleQueueTooltip}
                    aria-label={toggleQueueTooltip}
                    aria-expanded={!queueCollapsed}
                    className={cn(
                      "flex h-6 min-w-0 flex-1 items-center gap-1.5 rounded-md px-2",
                      "text-tiny font-medium text-muted-foreground transition-colors",
                      "hover:bg-glass-fill/75 hover:text-foreground",
                      "focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring",
                    )}
                  >
                    <Clock3 className="size-3 shrink-0" />
                    {/* 标题很短，窄面板里优先保住条数；"已暂停"先截断（旁边的继续按钮已表明暂停）。 */}
                    <span className="shrink-0 whitespace-nowrap">
                      {t("chat.queue.title").replace("{count}", String(queuedTurns.length))}
                    </span>
                    {queuePaused ? (
                      <span className="min-w-0 truncate text-muted-foreground" role="status">
                        {t("chat.queue.paused")}
                      </span>
                    ) : null}
                    <ChevronUp
                      className={cn(
                        "ml-auto size-3 shrink-0 transition-transform duration-200 ease-out",
                        queueCollapsed && "rotate-180",
                      )}
                    />
                  </button>
                  {typeof queuePaused === "boolean" && onQueuePausedChange ? (
                    <button
                      type="button"
                      data-workbench-preserve-focus=""
                      disabled={queueControlPending}
                      onClick={() => onQueuePausedChange(!queuePaused)}
                      aria-label={t(queuePaused ? "chat.queue.resume" : "chat.queue.pause")}
                      title={t("chat.queue.pauseHint")}
                      className="h-6 shrink-0 rounded-md px-2 text-tiny font-medium text-muted-foreground hover:bg-glass-fill/75 hover:text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50"
                    >
                      {t(queuePaused ? "chat.queue.resume" : "chat.queue.pause")}
                    </button>
                  ) : null}
                </div>
                <div
                  aria-hidden={queueCollapsed}
                  className={cn(
                    "grid transition-[grid-template-rows,opacity] duration-200 ease-out",
                    queueCollapsed ? "grid-rows-[0fr] opacity-0" : "grid-rows-[1fr] opacity-100",
                  )}
                >
                  <div className="min-h-0 overflow-hidden">
                    <div className="relative min-h-0 pt-0.5">
                      <ul
                        ref={queueListRef}
                        className={cn(
                          "chat-queue-scroll flex min-w-0 flex-col gap-0.5 overflow-x-hidden overscroll-contain",
                          "[scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden [&::-webkit-scrollbar]:size-0",
                          queuedTurns.length > 3
                            ? "h-88px overflow-y-scroll"
                            : "max-h-88px overflow-y-hidden",
                        )}
                      >
                        {queuedTurns.map((item, index) => (
                          <li
                            key={item.id}
                            className={cn(
                              "relative grid h-7 min-h-7 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5",
                              "rounded-md pl-2 pr-1 text-xs transition-colors",
                              "hover:bg-glass-fill/75",
                            )}
                          >
                            <span className="w-3 shrink-0 text-center text-tiny tabular-nums text-muted-foreground/60">
                              {index + 1}
                            </span>
                            <div className="flex min-w-0 items-center gap-1.5 overflow-hidden">
                              <span
                                className={cn(
                                  "block min-w-6 flex-1 overflow-hidden",
                                  "text-ellipsis whitespace-nowrap text-xs leading-4 text-foreground/88",
                                )}
                              >
                                {item.previewText || t("chat.queue.emptyMessage")}
                              </span>
                              {/* 附件数最多占一半：宽屏显示全文，窄 Pane 里和预览对半让位。 */}
                              {item.fileCount > 0 ? (
                                <span className="min-w-0 max-w-[50%] overflow-hidden text-ellipsis whitespace-nowrap text-tiny leading-4 text-muted-foreground">
                                  {t("chat.queue.fileCount").replace(
                                    "{count}",
                                    String(item.fileCount),
                                  )}
                                </span>
                              ) : null}
                            </div>
                            <div className="flex shrink-0 items-center gap-0.5">
                              <RuntimeControlTooltip label={t("chat.queue.moveUp")}>
                                <button
                                  type="button"
                                  disabled={queueCollapsed || index === 0}
                                  onClick={() => onMoveQueuedTurnUp(item.id)}
                                  aria-label={t("chat.queue.moveUp")}
                                  className={cn(
                                    "inline-flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors",
                                    "hover:bg-background/80 hover:text-foreground disabled:pointer-events-none disabled:opacity-25",
                                  )}
                                >
                                  <ArrowUp className="size-3" />
                                </button>
                              </RuntimeControlTooltip>
                              <RuntimeControlTooltip label={t("chat.queue.edit")}>
                                <button
                                  type="button"
                                  disabled={queueCollapsed}
                                  onClick={() => onEditQueuedTurn(item.id)}
                                  aria-label={t("chat.queue.edit")}
                                  className={cn(
                                    "inline-flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors",
                                    "hover:bg-background/80 hover:text-foreground",
                                  )}
                                >
                                  <SquarePen className="size-3" />
                                </button>
                              </RuntimeControlTooltip>
                              <RuntimeControlTooltip label={t("chat.queue.runNow")}>
                                <button
                                  type="button"
                                  disabled={queueCollapsed}
                                  onClick={() => onRunQueuedTurnNow(item.id)}
                                  aria-label={t("chat.queue.runNow")}
                                  className={cn(
                                    "inline-flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors",
                                    "hover:bg-background/80 hover:text-foreground",
                                  )}
                                >
                                  <Play className="size-3" />
                                </button>
                              </RuntimeControlTooltip>
                              <RuntimeControlTooltip label={t("chat.queue.delete")}>
                                <button
                                  type="button"
                                  disabled={queueCollapsed}
                                  onClick={() => onRemoveQueuedTurn(item.id)}
                                  aria-label={t("chat.queue.delete")}
                                  className={cn(
                                    "inline-flex size-5 items-center justify-center rounded-md text-muted-foreground transition-colors",
                                    "hover:bg-destructive/10 hover:text-destructive",
                                  )}
                                >
                                  <Trash2 className="size-3" />
                                </button>
                              </RuntimeControlTooltip>
                            </div>
                          </li>
                        ))}
                      </ul>
                    </div>
                  </div>
                </div>
              </div>
            ) : null}
          </div>
        ) : null}

        {/* Holds the approval bar so the effect above can tell whether the caret is on it. */}
        <div ref={approvalSlotRef} className="contents">
          {approvalBar}
        </div>
        {/* 澄清面板浮在输入卡片正上方（原先是卡片内嵌段）：与队列面板同级，
            直接顶在卡片上缘。审批面板接管输入区时同样让位。 */}
        {clarifyOpen && runClarifyTurn && approvalBar == null ? (
          <ClarifyPanel
            state={clarifySession.state}
            busy={clarifySession.state.status === "asking"}
            onSubmitAnswers={clarifySession.submitAnswers}
            onGenerateNow={clarifySession.generateNow}
            onRetry={clarifySession.retry}
            onClose={() => {
              clarifySession.close();
              setClarifyOpen(false);
            }}
          />
        ) : null}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Escape 捕获仅在展开态生效，焦点始终在内部 textbox 上，包装层不参与 Tab 序。 */}
        <div
          hidden={approvalBar != null}
          data-testid="chat-composer"
          data-composer-draft={composerIsEmpty ? undefined : ""}
          ref={glassCardRef}
          data-file-upload-drop-zone=""
          data-file-upload-conversation-id={conversationId}
          data-workspace-path-drop-zone={workspacePathDropState ?? "idle"}
          data-conversation-reference-drop-zone={
            canDropConversationReference ? "enabled" : "disabled"
          }
          data-conversation-reference-drop-conversation-id={conversationId}
          onDragEnter={handleComposerDragEnter}
          onDragOver={handleComposerDragOver}
          onDragLeave={handleComposerDragLeave}
          onDrop={handleComposerDrop}
          onKeyDown={
            isComposerExpanded
              ? (event) => {
                  // mention 弹层消费 Escape 时会 preventDefault，此处让路。
                  if (event.key === "Escape" && !event.defaultPrevented) {
                    // Consumed: the same press must not also stop the run.
                    event.preventDefault();
                    setComposerExpanded(false);
                  }
                }
              : undefined
          }
          className={cn(
            // 过渡只针对 focus-within 的配色/阴影；不能用 transition-all——
            // 展开态切换 flex-grow 时会被一并动画，导致卡片先跳顶再长满的闪动。
            // 常驻 flex-col：FLIP 动画把卡片钳在中间高度时，flex-1 的编辑器
            // 区吸收多余空间，工具栏才能始终贴住卡片底边。
            "composer-glass-card @container relative flex flex-col overflow-hidden",
            "rounded-4xl border border-border/65 bg-muted transition-colors focus-within:border-border",
            surface === "desktop" && "z-10",
            isComposerExpanded && "min-h-0 flex-1",
          )}
        >
          {workspacePathDropState ? (
            <div
              aria-hidden
              className={cn(
                "pointer-events-none absolute inset-0 z-40 flex items-center justify-center",
                "rounded-3xl border-2 border-dashed bg-background/90 text-sm font-medium backdrop-blur-sm",
                workspacePathDropState === "accept"
                  ? "border-info/70 text-info"
                  : "border-destructive/60 text-destructive",
              )}
            >
              {workspacePathDropState === "accept"
                ? t("chat.workspacePathDrop.reference")
                : t("chat.workspacePathDrop.crossProject")}
            </div>
          ) : conversationDropReference ? (
            <div
              className={cn(
                "pointer-events-none absolute inset-1 z-50 flex items-center justify-center",
                "rounded-3xl border border-dashed border-primary/45 bg-background/88 px-6",
                "text-center shadow-inner backdrop-blur-sm",
              )}
            >
              <span
                className={cn(
                  "max-w-full truncate rounded-full bg-primary/10 px-3 py-1.5",
                  "text-xs font-medium text-primary",
                )}
              >
                {t("chat.conversationReference.drop").replace(
                  "{title}",
                  conversationDropReference.title,
                )}
              </span>
            </div>
          ) : conversationDropNoticeText ? (
            <div
              className={cn(
                "pointer-events-none absolute inset-1 z-50 flex items-center justify-center",
                "rounded-3xl border border-dashed border-warning/45 bg-background/90 px-6",
                "text-center shadow-inner backdrop-blur-sm",
              )}
            >
              <span
                className={cn(
                  "max-w-full rounded-full bg-warning/10 px-3 py-1.5",
                  "text-xs font-medium text-warning",
                )}
              >
                {conversationDropNoticeText}
              </span>
            </div>
          ) : null}
          <div
            className={cn(
              "composer-input-surface relative z-10 flex flex-col overflow-hidden rounded-4xl bg-background",
              isComposerExpanded && "min-h-0 flex-1",
            )}
          >
            {pendingUploadedFiles.length > 0 ? (
              <div
                ref={attachmentListRef}
                className={cn(
                  "upload-file-list relative z-10 flex shrink-0 items-center gap-1.5 overflow-x-auto",
                  "overflow-y-hidden overscroll-x-contain pb-1 pl-4 pr-12 pt-2",
                  "[scrollbar-width:none] [-ms-overflow-style:none] [&::-webkit-scrollbar]:hidden [&::-webkit-scrollbar]:size-0",
                )}
              >
                {pendingUploadedFiles.map((file) => (
                  <PendingComposerAttachment
                    key={`${file.relativePath}-${file.absolutePath ?? file.fileName}`}
                    file={file}
                    workdir={workdir}
                    disabled={controlsDisabled}
                    removeLabel={t("chat.upload.removeFile")}
                    previewLabel={t("chat.upload.previewImage")}
                    closePreviewLabel={t("chat.upload.closePreview")}
                    imagePreviewLoader={onLoadUploadedImagePreview}
                    onRemove={handleRemovePendingUpload}
                    annotated={imageAnnotation.isAnnotated(file.relativePath)}
                    onAnnotate={
                      imageAnnotation.enabled
                        ? (target, src) => void imageAnnotation.startAnnotation(target, src)
                        : undefined
                    }
                    onRevertAnnotation={
                      imageAnnotation.isAnnotated(file.relativePath)
                        ? (target) => void imageAnnotation.revertAnnotation(target)
                        : undefined
                    }
                  />
                ))}
              </div>
            ) : null}

            {showComposerExpandToggle ? (
              <button
                type="button"
                onClick={toggleComposerExpanded}
                title={toggleComposerExpandTooltip}
                aria-label={toggleComposerExpandTooltip}
                aria-expanded={isComposerExpanded}
                className={cn(
                  "absolute right-3 top-2 z-20 inline-flex size-8 items-center justify-center",
                  "rounded-full bg-clip-content p-0.5 text-muted-foreground/70 outline-hidden transition-[background-color,color,scale]",
                  "hover:bg-muted/60 hover:text-foreground active:scale-90 focus-visible:bg-muted/60",
                )}
              >
                {isComposerExpanded ? (
                  <Minimize2 className="size-4" />
                ) : (
                  <Maximize2 className="size-4" />
                )}
              </button>
            ) : null}

            {/* 常驻 flex-1：动画把卡片钳在中间高度时由本区吸收伸缩，工具栏才能
              全程贴住卡片底边。min-h-0 只在展开态加——折叠态靠自动最小高度
              (= 编辑器钳制高) 撑起卡片的固有高度，加了会塌缩。

              pr-12 为右上角展开按钮让位。让位必须做在本容器上，**不能只给编辑器加
              pr-8**——padding 不改变滚动条位置（滚动条恒贴 border box 右缘），
              只挡文字不挡滚动条，溢出时那条 6px 轨会直接压在展开图标上。
              收窄编辑器 border box 才能把滚动条一并推到按钮左侧。 */}
            <div
              className={cn(
                "relative flex flex-1 pl-4 pr-12",
                pendingUploadedFiles.length > 0 ? "pt-1.5" : "pt-3",
                isComposerExpanded && "min-h-0",
              )}
              onFocusCapture={() => {
                // Make room for the on-screen keyboard.
                setControlsOpen(false);
                onPrepareChatRuntime?.();
              }}
              onInput={handleComposerInput}
            >
              <MentionComposer
                ref={composerRef}
                onSend={handleComposerSend}
                onEmptyChange={handleComposerEmptyChange}
                onBusyChange={onComposerBusyChange}
                onPasteFiles={onPasteFiles}
                loadHistoryPrompts={loadHistoryPrompts}
                placeholder={inputPlaceholder}
                disabled={isInputDisabled || stt.active}
                workdir={workdir}
                enabledSkills={enabledSkills}
                conversationMentionsEnabled={conversationMentions.enabled}
                conversations={conversationMentions.conversations}
                searchConversations={conversationMentions.search}
                currentConversationId={conversationId}
                mentionApps={mentionApps}
                mentionRoles={mentionRoles}
                commandHost={effectiveCommandHost}
                onCycleMode={canCycleMode ? handleCycleMode : undefined}
                className={cn(
                  // 右让位由外层容器 pr-12 统一承担（见上），此处不再补 pr——
                  // 编辑器自身的右内距只会把文字推开、留下滚动条压在控制列上。
                  // min-h 覆盖编辑器默认 70px，为卡片下方的会话统计栏留出高度预算。
                  "min-h-60px p-0",
                  isComposerExpanded &&
                    (surface === "desktop" ? "h-full max-h-none" : "h-full! max-h-none!"),
                )}
              />
            </div>

            <div className="relative flex items-center justify-between gap-2 px-3 pb-2 pt-0.5">
              <div className="flex min-w-0 flex-1 items-center gap-1">
                {collapseControls ? (
                  <button
                    type="button"
                    onClick={() => setControlsOpen((open) => !open)}
                    aria-label={t("chat.composer.moreControls")}
                    aria-expanded={showControls}
                    aria-controls={controlsId}
                    data-testid="composer-more-controls"
                    className={addButtonClass}
                  >
                    {addButtonContent}
                  </button>
                ) : (
                  <DropdownMenu>
                    <ShortcutTooltip
                      label={addMenuTooltip}
                      triggerDisabled={composerAddMenuDisabled}
                    >
                      <DropdownMenuTrigger
                        render={
                          <button
                            type="button"
                            disabled={composerAddMenuDisabled}
                            aria-label={addMenuTooltip}
                            className={addButtonClass}
                          />
                        }
                      >
                        {addButtonContent}
                      </DropdownMenuTrigger>
                    </ShortcutTooltip>
                    <DropdownMenuContent
                      variant="soft"
                      className="flex w-60 flex-col overflow-hidden"
                      side="top"
                      align="start"
                    >
                      <DropdownMenuLabel>{t("chat.upload.addSection")}</DropdownMenuLabel>
                      <DropdownMenuItem
                        onSelect={onPickReadableFiles}
                        disabled={uploadDisabled}
                        className="gap-2"
                      >
                        <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="font-medium leading-5">{t("chat.upload.files")}</span>
                      </DropdownMenuItem>
                      <DropdownMenuItem
                        onSelect={onPickWorkspaceFolder}
                        disabled={uploadDisabled}
                        className="gap-2"
                      >
                        <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="font-medium leading-5">{t("chat.upload.folder")}</span>
                      </DropdownMenuItem>
                      {isAgentMode ? (
                        // 计划模式开关行:整行即开关,右侧迷你 switch 呈现状态。
                        // closeOnClick=false 让切换就地生效——开关动画可见,菜单
                        // 不弹跳;行为说明降为 hover 提示,不再挤占行内小字。
                        <DropdownMenuItem
                          closeOnClick={false}
                          role="menuitemcheckbox"
                          aria-checked={chatRuntimeControls.planModeEnabled}
                          title={t("chat.runtime.planModeHint")}
                          onSelect={() =>
                            onChatRuntimeControlsChange({
                              planModeEnabled: !chatRuntimeControls.planModeEnabled,
                            })
                          }
                          className="gap-2"
                        >
                          <Lightbulb
                            className={cn(
                              "size-3.5 shrink-0 transition-colors",
                              chatRuntimeControls.planModeEnabled
                                ? "text-info"
                                : "text-muted-foreground",
                            )}
                          />
                          <span className="min-w-0 flex-1 truncate font-medium leading-5">
                            {t("chat.runtime.planModeTitle")}
                          </span>
                          <SwitchIndicator
                            className="ml-auto"
                            checked={chatRuntimeControls.planModeEnabled}
                          />
                        </DropdownMenuItem>
                      ) : null}
                    </DropdownMenuContent>
                  </DropdownMenu>
                )}

                {/* 计划模式开启指示(Codex 风格 pill):一眼可见,点击即关。 */}
                {isAgentMode && chatRuntimeControls.planModeEnabled ? (
                  <button
                    type="button"
                    disabled={controlsDisabled}
                    onClick={() => onChatRuntimeControlsChange({ planModeEnabled: false })}
                    title={t("chat.runtime.planModeSlashOff")}
                    aria-label={t("chat.runtime.planModeSlashOff")}
                    className={cn(
                      "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-info/10 px-2.5",
                      "text-xs font-medium text-info outline-hidden transition-colors",
                      "hover:bg-info/15 focus-visible:ring-2 focus-visible:ring-primary/35 disabled:pointer-events-none disabled:opacity-40",
                    )}
                  >
                    <Lightbulb className="size-3.5 shrink-0" />
                    <span className="truncate">{t("chat.runtime.planMode")}</span>
                  </button>
                ) : null}

                {clarifyEnabled && !collapseControls ? (
                  <RuntimeControlTooltip label={t("chat.clarify.title")}>
                    <button
                      type="button"
                      disabled={clarifyButtonDisabled}
                      onClick={handleClarifyToggle}
                      aria-label={t("chat.clarify.title")}
                      aria-pressed={clarifyOpen}
                      title={clarifyButtonDisabled ? t("chat.clarify.buttonDisabled") : undefined}
                      className={cn(
                        "composer-toolbar-action inline-flex size-8 shrink-0 items-center justify-center rounded-full outline-hidden",
                        "transition-colors hover:bg-muted/60 focus-visible:bg-muted/60",
                        "disabled:pointer-events-none disabled:opacity-40",
                        clarifyOpen && "bg-muted/60 text-foreground",
                      )}
                    >
                      <WandSparkles className="size-4" />
                    </button>
                  </RuntimeControlTooltip>
                ) : null}

                {stt.available ? (
                  <RuntimeControlTooltip
                    label={stt.active ? t("chat.stt.stop") : t("chat.stt.start")}
                  >
                    <button
                      type="button"
                      disabled={isInputDisabled}
                      onClick={stt.toggle}
                      aria-label={stt.active ? t("chat.stt.stop") : t("chat.stt.start")}
                      aria-pressed={stt.active}
                      className={cn(
                        "composer-toolbar-action inline-flex size-8 shrink-0 items-center justify-center rounded-full outline-hidden",
                        "transition-colors hover:bg-muted/60 focus-visible:bg-muted/60",
                        "disabled:pointer-events-none disabled:opacity-40",
                        stt.active
                          ? "bg-destructive/10 text-destructive"
                          : "text-muted-foreground hover:text-foreground",
                      )}
                    >
                      {stt.state === "requesting-permission" ||
                      stt.state === "buffering" ||
                      stt.state === "stopping" ? (
                        <Loader2 className="size-4 animate-spin" />
                      ) : stt.active ? (
                        <Square className="size-3.5 fill-current" />
                      ) : (
                        <Mic className="size-4" />
                      )}
                    </button>
                  </RuntimeControlTooltip>
                ) : null}
              </div>

              <div className="flex shrink-0 items-center gap-1">
                <ShortcutTooltip
                  label={primaryActionTitle}
                  shortcut={isSending && !canQueueDraftWhileSending ? "Escape" : sendShortcutKeys}
                  triggerDisabled={isSending ? false : sendDisabled}
                >
                  <Button
                    disabled={isSending ? false : sendDisabled}
                    onClick={() => {
                      if (canQueueDraftWhileSending) {
                        handleComposerSend();
                        return;
                      }
                      if (isSending) {
                        onStop();
                        return;
                      }
                      if (sendDisabled) return;
                      handleComposerSend();
                    }}
                    size="sm"
                    aria-label={primaryActionTitle}
                    data-testid="composer-send"
                    data-sending={isSending ? "true" : "false"}
                    style={
                      canQueueDraftWhileSending
                        ? {
                            backgroundColor: "var(--ui-color-hsl-160-84-39)",
                            backgroundImage: "none",
                            color: "white",
                          }
                        : isSending
                          ? {
                              backgroundColor: "var(--destructive)",
                              backgroundImage: "none",
                              color: "var(--destructive-foreground)",
                            }
                          : undefined
                    }
                    className={cn(
                      // 点击区保持 32px；背景经 p-0.5 + bg-clip-content 只涂 28px 内圆，
                      // 与用量环外径、展开按钮悬停圆等大，避免实心圆盘显大。
                      "size-8 shrink-0 rounded-full border-0 bg-clip-content p-0.5 shadow-none transition-all",
                      "[&_svg]:stroke-[2.25]",
                      canQueueDraftWhileSending
                        ? "hover:brightness-105 active:scale-95"
                        : isSending
                          ? "hover:opacity-90 active:scale-95"
                          : "disabled:opacity-100 [&:not(:disabled)]:bg-foreground [&:not(:disabled)]:text-background [&:not(:disabled)]:hover:bg-foreground/85 [&:not(:disabled)]:active:scale-95 disabled:bg-muted/60 disabled:text-muted-foreground",
                    )}
                  >
                    {canQueueDraftWhileSending ? (
                      <ArrowUp className="size-4" />
                    ) : isSending ? (
                      <Square className="size-3 fill-current" />
                    ) : (
                      <ArrowUp className="size-4" />
                    )}
                  </Button>
                </ShortcutTooltip>
              </div>
            </div>
          </div>

          <div
            id={controlsId}
            hidden={!showControls}
            className={cn(
              "composer-control-deck relative z-0 min-h-9 shrink-0 bg-muted",
              collapseControls
                ? cn(showControls && "grid grid-cols-2 gap-1 p-2", PANEL_CONTROLS_CLASS)
                : "flex items-center justify-between gap-2 px-3 py-1",
            )}
          >
            {collapseControls ? (
              <>
                <PanelAction
                  icon={<Paperclip className="size-4 shrink-0 text-muted-foreground" />}
                  label={t("chat.upload.files")}
                  disabled={uploadDisabled}
                  onClick={() => {
                    setControlsOpen(false);
                    onPickReadableFiles();
                  }}
                />
                <PanelAction
                  icon={<FolderOpen className="size-4 shrink-0 text-muted-foreground" />}
                  label={t("chat.upload.folder")}
                  disabled={uploadDisabled}
                  onClick={() => {
                    setControlsOpen(false);
                    onPickWorkspaceFolder();
                  }}
                />
                {isAgentMode ? (
                  <PanelAction
                    icon={<Lightbulb className="size-4 shrink-0" />}
                    label={t("chat.runtime.planModeTitle")}
                    disabled={controlsDisabled}
                    pressed={chatRuntimeControls.planModeEnabled}
                    onClick={() =>
                      onChatRuntimeControlsChange({
                        planModeEnabled: !chatRuntimeControls.planModeEnabled,
                      })
                    }
                  />
                ) : null}
                {clarifyEnabled ? (
                  <PanelAction
                    icon={<WandSparkles className="size-4 shrink-0" />}
                    label={t("chat.clarify.title")}
                    disabled={clarifyButtonDisabled}
                    onClick={() => {
                      setControlsOpen(false);
                      handleClarifyToggle();
                    }}
                  />
                ) : null}
              </>
            ) : null}
            <div
              className={
                collapseControls
                  ? "contents"
                  : "flex min-w-0 flex-1 items-center gap-1 overflow-x-clip"
              }
            >
              {/* The mode notice floats over the controls beside the picker
                  instead of pushing them out of a narrow deck. */}
              <span
                className={cn(
                  "relative flex items-center",
                  collapseControls ? "min-w-0" : "shrink-0",
                )}
              >
                {commandSafetyMode && onCommandSafetyModeChange ? (
                  <CommandSafetyModeSelector
                    showLabel={collapseControls}
                    value={commandSafetyMode}
                    disabled={controlsDisabled || !isAgentMode}
                    onChange={onCommandSafetyModeChange}
                    onConfigureAutoReview={() => onOpenSettings("systemTools")}
                    shortcutHint={
                      canCycleMode
                        ? t("chat.safety.cycleShortcut").replace(
                            "{keys}",
                            formatShortcutLabel("Shift+Tab"),
                          )
                        : undefined
                    }
                  />
                ) : null}
                <span role="status" aria-live="polite">
                  {modeCycleNotice ? (
                    <span
                      key={modeCycleNotice.key}
                      data-mode-cycle-notice=""
                      className="pointer-events-none absolute top-1/2 left-full z-10 ml-1 -translate-y-1/2 whitespace-nowrap rounded-full border border-border bg-popover px-2 py-0.5 text-xs font-medium text-popover-foreground shadow-sm"
                    >
                      {modeCycleNotice.text}
                    </span>
                  ) : null}
                </span>
              </span>

              <ComposerRoleControl
                conversationId={conversationId}
                isSending={isSending}
                disabled={controlsDisabled}
                modelOptions={modelOptions}
                selectedValue={selectedValue}
                onSelectModel={onSelectModel}
                onChatRuntimeControlsChange={onChatRuntimeControlsChange}
              />

              <ComposerModelControls
                executionMode={executionMode}
                hasModels={hasModels}
                currentModelLabel={modelLabel}
                modelOptions={modelOptions}
                selectedValue={selectedValue}
                chatRuntimeControls={chatRuntimeControls}
                reasoningOptions={reasoningOptions}
                thinkingAlwaysOn={thinkingAlwaysOn}
                disabled={controlsDisabled}
                onSelectModel={onSelectModel}
                onSelectExecutionMode={onSelectExecutionMode}
                onOpenSettings={onOpenSettings}
                onChatRuntimeControlsChange={onChatRuntimeControlsChange}
                open={modelPickerOpen}
                onOpenChange={setModelPickerOpen}
              />

              {/* The panel only lists what works: there is no Git on a phone. */}
              {!collapseControls || gitWriteEnabled ? (
                <GitBranchSelector
                  workdir={workdir}
                  gitClient={gitClient}
                  workspaceActivityClient={workspaceActivityClient}
                  disabled={controlsDisabled}
                  canWrite={gitWriteEnabled}
                  disabledMessage={gitDisabledMessage}
                  onOpenWorktree={onOpenWorktree}
                  onWorktreeRemoved={onWorktreeRemoved}
                />
              ) : null}
            </div>

            {contextDisplayMode === "ring" || contextDisplayMode === "both" ? (
              <ComposerContextUsageRing
                source={contextUsageTokensSource}
                totalTokens={contextUsageTokens}
                contextWindow={contextWindow}
                disabled={controlsDisabled || isSending || manualCompactBlocked}
                onConfirm={onManualCompactConfirm}
              />
            ) : null}
          </div>
          {fileDropOverlay}
        </div>
        {/* 会话统计状态栏插槽：贴卡片下缘，与卡片同宽；审批面板可见时让位；
            只在 "ring" 展示模式下不挂载——"statsBar" 与 "both" 都渲染（§4.7）。 */}
        {statsBar && approvalBar == null && contextDisplayMode !== "ring" ? statsBar : null}
      </div>
      {imageAnnotation.dialog}
    </div>
  );
});
