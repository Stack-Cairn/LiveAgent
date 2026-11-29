import { invoke } from "@liveagent/app/shims/tauriCore";
import { listen } from "@liveagent/app/shims/tauriEvent";
import { openUrl } from "@liveagent/app/shims/tauriOpener";
import { ApplicationView } from "@liveagent/ui/application/ApplicationView";
import { AppHeaderFrame, AppWorkbenchChrome } from "@liveagent/ui/application/AppWorkbenchChrome";
import { useApplicationViewState } from "@liveagent/ui/application/useApplicationViewState";
import { ConversationViewTabs } from "@liveagent/ui/components/chat/ConversationViewTabs";
import type { RunClarifyTurn } from "@liveagent/ui/components/chat/clarify/clarifyTypes";
import { HistoryShareModal } from "@liveagent/ui/components/chat/HistoryShareModal";
import type { MentionComposerDraft } from "@liveagent/ui/components/chat/MentionComposer";
import { SharedHistoryManagerModal } from "@liveagent/ui/components/chat/SharedHistoryManagerModal";
import { WorkspaceCloneModal } from "@liveagent/ui/components/chat/WorkspaceCloneModal";
import { WorkspaceProjectSettingsModal } from "@liveagent/ui/components/chat/WorkspaceProjectSettingsModal";
import { PanelLeft, PanelLeftClose } from "@liveagent/ui/components/IconSet";
import { OnboardingHost } from "@liveagent/ui/components/onboarding/OnboardingHost";
import { ProjectToolsPanelToggle } from "@liveagent/ui/components/project-tools/ProjectToolsPanelToggle";
import { RightDockPanel } from "@liveagent/ui/components/project-tools/RightDockPanel";
import {
  WorkspaceMainPanel,
  WorkspacePanelGroup,
  WorkspaceToolsPanel,
} from "@liveagent/ui/components/project-tools/WorkspacePanels";
import { ThemeToggleButton } from "@liveagent/ui/components/ThemeToggleButton";
import { useConfirmDialog } from "@liveagent/ui/components/ui/confirm-dialog";
import { SidebarProvider, useSidebar } from "@liveagent/ui/components/ui/sidebar";
import { PaneChrome } from "@liveagent/ui/components/workbench/PaneChrome";
import {
  type ProjectToolPaneEnvironment,
  ProjectToolPaneHost,
} from "@liveagent/ui/components/workbench/ProjectToolPaneHost";
import { UnsupportedPaneSurface } from "@liveagent/ui/components/workbench/surfaces/UnsupportedPaneSurface";
import {
  WORKBENCH_CANVAS_DIVIDER_SIZE,
  WorkbenchCanvas,
} from "@liveagent/ui/components/workbench/WorkbenchCanvas";
import { WorkbenchEmptyState } from "@liveagent/ui/components/workbench/WorkbenchEmptyState";
import { useWorkspaceOverlays } from "@liveagent/ui/components/workspace-editor/useWorkspaceOverlays";
import { WorkspaceOverlayHost } from "@liveagent/ui/components/workspace-editor/WorkspaceOverlayHost";
import { isWorkspacePreviewPath } from "@liveagent/ui/components/workspace-editor/workspaceImagePreview";
import { useLocale } from "@liveagent/ui/i18n/index";
import { getAutomationState, useAutomation } from "@liveagent/ui/lib/automation/index";
import {
  base64ToBytes,
  type EmbeddedBrowserClient,
  type EmbeddedBrowserScreenshot,
  embeddedBrowserScreenshotFileName,
  isBlankBrowserTab,
} from "@liveagent/ui/lib/browser/embeddedBrowser";
import { setInAppBrowserLinkHandler } from "@liveagent/ui/lib/browser/inAppLinkRouter";
import { formatCheckpointRewoundNotification } from "@liveagent/ui/lib/chat/checkpointRewind";
import {
  type CommandPaletteAction,
  type CommandPaletteFileSourceProvider,
  isMacLikePlatform,
} from "@liveagent/ui/lib/chat/commandPalette";
import {
  buildCommandPaletteActions,
  SHARED_COMMAND_PALETTE_SETTINGS_SECTIONS,
} from "@liveagent/ui/lib/chat/commandPaletteActions";
import type {
  ComposerCommandHost,
  ComposerTurnCommand,
} from "@liveagent/ui/lib/chat/composerCommands";
import { searchMentionConversations } from "@liveagent/ui/lib/chat/conversationSearch";
import { mentionableSidebarConversations } from "@liveagent/ui/lib/chat/mentionConversationScope";
import { rememberSshHostNames } from "@liveagent/ui/lib/chat/sshManagerDisplay";
import { nextThinkingLevel } from "@liveagent/ui/lib/chat/thinkingLevels";
import { useChangedFilesActions } from "@liveagent/ui/lib/chat/useChangedFilesActions";
import { useChatFileLinkNavigation } from "@liveagent/ui/lib/chat/useChatFileLinkNavigation";
import {
  useComposerActions,
  useComposerSkillSelection,
  useInsertCodeReviewSkill,
} from "@liveagent/ui/lib/chat/useComposerActions";
import { useMentionApps } from "@liveagent/ui/lib/chat/useMentionApps";
import {
  activateRightDockTab,
  isFocusInRightDock,
  resolveCloseContextTarget,
  resolveTerminalToggle,
} from "@liveagent/ui/lib/chat/workbenchCommands";
import { requestDiagnosticsExport } from "@liveagent/ui/lib/diagnostics/exportRequests";
import { parseModelValue } from "@liveagent/ui/lib/models/modelValue";
import { useThinkingLiveVersion } from "@liveagent/ui/lib/models/useThinkingLive";
import { setPreferredMonacoNlsLocale } from "@liveagent/ui/lib/monacoNls";
import {
  isWorkbenchNavigationLocationOpenable,
  parseNavigationLocation,
  useNavigationHistory,
  workbenchNavigationLocation,
} from "@liveagent/ui/lib/navigation/navigationHistory";
import { requestOnboarding } from "@liveagent/ui/lib/onboarding/onboardingState";
import { releaseProjectToolFromDock } from "@liveagent/ui/lib/projectTools/releaseProjectToolFromDock";
import { useRightDockSettings } from "@liveagent/ui/lib/projectTools/useRightDockSettings";
import { normalizeSidebarShortcuts } from "@liveagent/ui/lib/settings/sidebarShortcuts";
import type { ChatRuntimeControls } from "@liveagent/ui/lib/settings/types";
import { buildGatewayPublicBaseUrl } from "@liveagent/ui/lib/shared/gatewayPublicUrl";
import { cn } from "@liveagent/ui/lib/shared/utils";
import type {
  ConversationOpenOptions,
  ConversationOpenRequest,
} from "@liveagent/ui/lib/sidebar/openController";
import {
  type ConversationOpenState,
  createConversationOpenController,
} from "@liveagent/ui/lib/sidebar/openController";
import { conversationMatchesScope } from "@liveagent/ui/lib/sidebar/scope";
import {
  selectConversations,
  selectRunningConversationIds,
} from "@liveagent/ui/lib/sidebar/selectors";
import { createSidebarStore } from "@liveagent/ui/lib/sidebar/store";
import type { SidebarConversation } from "@liveagent/ui/lib/sidebar/types";
import { useSidebarSelector } from "@liveagent/ui/lib/sidebar/useSidebarSelector";
import { useChatSkills } from "@liveagent/ui/lib/skills/useChatSkills";
import {
  mergeTerminalSession,
  reconcileSshTerminalSessions,
  removeTerminalSession,
  terminalSessionBelongsToProject,
} from "@liveagent/ui/lib/terminal/sessionStore";
import type { TerminalSession } from "@liveagent/ui/lib/terminal/types";
import { useConversationViewState } from "@liveagent/ui/lib/trajectory/useConversationViewState";
import type { LocalTunnelClient } from "@liveagent/ui/lib/tunnels/constants";
import {
  commitProjectToolDrop,
  commitWorkspaceDropConversation,
  findAdjacentPaneId,
  findParentSplitId,
  hitTestWorkbenchDrop,
  leasedProjectToolKinds,
  openProjectToolInSplit,
  type PendingWorkspaceDropOperation,
  projectToolSurfaceTitleKey,
  shouldDeferWorkspaceDropConversationSync,
  type WorkbenchCommandError,
  type WorkbenchGeometry,
} from "@liveagent/ui/lib/workbench/index";
import { useTerminalPaneCloseFlow } from "@liveagent/ui/lib/workbench/terminalPaneClose";
import {
  type ConversationWorkbenchSurface,
  isProjectToolSurface,
  type PaneRecord,
  PROJECT_TOOL_SURFACE_KINDS,
  type ProjectRef,
  type ProjectToolSurfaceKind,
  surfaceIdentityKey,
  surfaceProjectRef,
} from "@liveagent/ui/lib/workbench/types";
import {
  type CSSProperties,
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { loadComposerUploadedImagePreview } from "../agent-ui-adapters/composerImagePreview";
import { kbrainSettingsAdapter } from "../agent-ui-adapters/kbrainSettings";
import { desktopSettingsSearch } from "../agent-ui-adapters/settingsSearch";
import { createTauriTrajectoryHost } from "../agent-ui-adapters/trajectory";
import { WorkspaceCloneTaskOverlayAdapter } from "../agent-ui-adapters/workspaceCloneTasks";
import { desktopWorkspaceProjectRootClient } from "../agent-ui-adapters/workspaceProjectRoots";
import { PaneLoadingSkeleton } from "../components/app/PaneLoadingSkeleton";
import { isMacOsTauri, MacOsTitleBarToggle } from "../components/MacOsTitleBarSpacer";
import { WindowsTitleBar } from "../components/WindowsTitleBar";
import { createTauriEmbeddedBrowserClient } from "../lib/browser/tauriEmbeddedBrowserClient";
import type { CompactionStatus } from "../lib/chat/compaction/types";
import {
  buildRequestContext,
  type ConversationViewState,
  createConversationStateFromContext,
  type RenderTimelineItem,
} from "../lib/chat/conversation/conversationState";
import type { ChatHistorySummary } from "../lib/chat/history/chatHistory";
import {
  buildFallbackConversationTitle,
  createConversationIdentity,
  createPendingHistoryItem,
  getFirstUserMessageText,
} from "../lib/chat/page/chatPageHelpers";
import { skillMentionInjection } from "../lib/chat/skills/mentionInjection";
import { tauriGitClient } from "../lib/git/tauriGitClient";
import { isKBrainBackendEnabled, isKBrainBrowserHost } from "../lib/host";
import { useKBrainCatalogSettings } from "../lib/kbrain/catalog";
import { createKBrainClient } from "../lib/kbrain/client";
import { useKBrainConversationReferencesSupported } from "../lib/kbrain/conversationReferences";
import {
  createKBrainFolderTrustClient,
  subscribeKBrainFolderTrustChanged,
} from "../lib/kbrain/folderTrust";
import { publishGoalState } from "../lib/kbrain/goalStore";
import { countKBrainSessions } from "../lib/kbrain/history";
import { subscribeHistoryImported } from "../lib/kbrain/manualHistoryImport";
import { getKBrainSessionId } from "../lib/kbrain/mapping";
import {
  setKBrainHtmlPreviewsPreferred,
  subscribeKBrainPanelsDockRequests,
} from "../lib/kbrain/sandboxedUiPreferences";
import { watchKBrainHistory } from "../lib/kbrain/watchHistory";
import { createUnreadConversationStore } from "../lib/notifications/runAttention";
import { resolveOnboardingAutoStart } from "../lib/onboardingAutoStart";
import { createProviderRuntimeConfig, toModelValue } from "../lib/providers/llm";
import {
  applyConversationThinking,
  findProviderModelConfig,
  getChatRuntimeReasoningLevelsForProvider,
  getRightDockFileTreeState,
  getSshProjectHostIds,
  isAgentDevMode,
  isAgentExecutionMode,
  isThinkingAlwaysOnForModel,
  normalizeChatRuntimeControlsForProvider,
  normalizeSelectedModelForProviders,
  openRightDockSingletonTab,
  parseSelectedModelJson,
  resolveEffectiveTheme,
  resolveWorkspaceResources,
  type SelectedModel,
  updateExecutionModeFromChatSelection,
  updateRightDockFileTreeState,
  updateSshProjectHostIds,
  updateSystem,
  updateWorkspaceResourceSettings,
  type WorkspaceProject,
  workspaceProjectPathKey,
} from "../lib/settings";
import { tauriSftpClient } from "../lib/sftp/tauriSftpClient";
import { createGuiSidebarBackend } from "../lib/sidebar/guiSidebarBackend";
import { desktopSttTransport } from "../lib/stt/desktopSttTransport";
import { createSubagentStoreManager } from "../lib/subagents";
import { loadKBrainSubagents } from "../lib/subagents/kbrainSubagentStore";
import { useWebviewZoom } from "../lib/system/webviewZoom";
import { toggleDesktopWindowPin } from "../lib/system/windowPin";
import { tauriTerminalClient } from "../lib/terminal/tauriTerminalClient";
import { cancelPendingAskUserQuestionsForConversation } from "../lib/tools/askUserQuestionTools";
import {
  answerPlanDecision,
  cancelPendingPlanDecisionsForConversation,
  getPendingPlanForConversation,
  isPlanApprovalMessage,
  registerPlanDecisionHandlers,
} from "../lib/tools/planModeTools";
import { cancelPendingToolApprovalsForConversation } from "../lib/tools/toolApproval";
import { clearMcpToolActivation } from "../lib/tools/toolSearchTools";
import { buildTrayMenuModel, syncTrayMenu } from "../lib/tray/trayMenu";
import { useTrayPrefs } from "../lib/tray/trayPrefs";
import { createTauriTunnelClient } from "../lib/tunnels/tauriTunnelClient";
import { tauriWorkspaceActivityClient } from "../lib/workspace-activity/tauriWorkspaceActivityClient";
import type { ChatPageProps } from "./chat/chatPageTypes";
import { asErrorMessage } from "./chat/chatPageUtils";
import { createGuiComposerCommandHost } from "./chat/composer/guiComposerCommandHost";
import { useComposerHistoryPrompts } from "./chat/composer/useComposerHistoryPrompts";
import { useKBrainComposerSkills } from "./chat/composer/useKBrainComposerSkills";
import type {
  ConversationControllerActions,
  ConversationSurfaceController,
} from "./chat/conversations/conversationControllerTypes";
import { createConversationSurfaceController } from "./chat/conversations/createConversationSurfaceController";
import { useConversationHydrationPhase } from "./chat/conversations/useConversationHydrationPhase";
import { useConversationPaneHostBridge } from "./chat/conversations/useConversationPaneHostBridge";
import { useConversationRuntimeEntrySnapshot } from "./chat/conversations/useConversationRuntimeEntrySnapshot";
import type {
  EnsureGatewayBridgeConversationReadyOptions,
  SendChatAction,
} from "./chat/gateway/gatewayBridgeTypes";
import { useGatewayBridgeListeners } from "./chat/gateway/useGatewayBridgeListeners";
import { useGatewayBridgeReadiness } from "./chat/gateway/useGatewayBridgeReadiness";
import { useGatewayRunMirrorCoordinator } from "./chat/gateway/useGatewayRunMirrorCoordinator";
import { useGatewayStatus } from "./chat/gateway/useGatewayStatus";
import { useBranchConversation } from "./chat/history/useBranchConversation";
import { useConversationHistoryActions } from "./chat/history/useConversationHistoryActions";
import { useSharedHistory } from "./chat/history/useSharedHistory";
import { useChatPageRuntimeStore } from "./chat/hooks/useChatPageRuntimeStore";
import {
  createContextUsageTokensSource,
  useContextUsageTokensSource,
} from "./chat/hooks/useContextUsageTokensSource";
import { useEditResend } from "./chat/hooks/useEditResend";
import { useHasConversationReply } from "./chat/hooks/useHasConversationReply";
import { useLiveTranscriptController } from "./chat/hooks/useLiveTranscriptController";
import { useNotifyToasts } from "./chat/hooks/useNotifyToasts";
import { MAX_UPLOAD_FILES, usePendingUploads } from "./chat/hooks/usePendingUploads";
import { useTauriFileDrop } from "./chat/hooks/useTauriFileDrop";
import { useUploadZoneDrop } from "./chat/hooks/useUploadZoneDrop";
import { RunAttentionNotifier } from "./chat/notifications/RunAttentionNotifier";
import {
  getQueuedConversationIds,
  removeQueuedChatTurnsForConversation,
} from "./chat/queue/chatTurnQueue";
import { useChatTurnQueue } from "./chat/queue/useChatTurnQueue";
import { createChatRuntimeHost } from "./chat/runtime/ChatRuntimeHost";
import {
  pruneIdleConversationRuntimeCaches,
  syncMovedConversationRuntimeWorkdir,
} from "./chat/runtime/chatPageRuntime";
import { createGuiClarifyRunner } from "./chat/runtime/clarifyRunner";
import {
  resolveActiveModelSelection,
  resolveEffectiveChatModelSelection,
} from "./chat/runtime/modelSelection";
import { resolvePromptClarifyModelSelection } from "./chat/runtime/providerRuntimeConfig";
import { useChatModelSelection } from "./chat/runtime/useChatModelSelection";
import {
  cancelManualCompaction,
  type ManualCompactionRequest,
  type ManualCompactionResult,
  useManualCompaction,
} from "./chat/runtime/useManualCompaction";
import { useProjectToolTextGenerationClient } from "./chat/runtime/useProjectToolTextGenerationClient";
import { useSendChatTurn } from "./chat/runtime/useSendChatTurn";
import {
  kbrainDockPluginsClient,
  useKBrainDockHtmlPreviews,
  useKBrainSandboxedUiCapabilities,
} from "./chat/sandboxed/KBrainSandboxedUi";
import { ChatSidebarContainer } from "./chat/sidebar/ChatSidebarContainer";
import {
  type ConversationPaneBinding,
  ConversationPaneHostEnvironmentProvider,
  type ConversationPaneRegistration,
  createConversationPaneHostEnvironment,
} from "./chat/surfaces/ConversationPaneHostEnvironment";
import { ConversationTrajectorySurface } from "./chat/surfaces/ConversationTrajectorySurface";
import { TerminalPaneHost } from "./chat/surfaces/TerminalPaneHost";
import { resolveWorkbenchPaneProject } from "./chat/workbench/paneProjectContext";
import { sessionWorkbench } from "./chat/workbench/sessionWorkbench";
import { commitTerminalDrop } from "./chat/workbench/terminalDropCommit";
import { releaseOrphanTerminalPaneLeases } from "./chat/workbench/terminalPaneLeaseStore";
import {
  createTerminalSurfaceId,
  findTerminalPaneForSession,
  terminalAppExitGuard,
  terminalPaneAutoLaunch,
  terminalPaneBindings,
  terminalPaneLease,
} from "./chat/workbench/terminalPaneRuntime";
import { useWindowWorkbench } from "./chat/workbench/useWindowWorkbench";
import {
  canSplitRectAtEdge,
  useWorkbenchDragSession,
  type WorkbenchDragUnavailableReason,
  type WorkbenchDropCommit,
} from "./chat/workbench/useWorkbenchDragSession";
import { useProjectTerminals } from "./chat/workspace/useProjectTerminals";
import { useWorkspaceProjectRemoval } from "./chat/workspace/useWorkspaceProjectRemoval";
import { useWorkspaceProjects } from "./chat/workspace/useWorkspaceProjects";

const ConversationPaneHost = lazy(async () => ({
  default: (await import("./chat/surfaces/ConversationPaneHost")).ConversationPaneHost,
}));
const RestorableConversationPaneHost = lazy(async () => ({
  default: (await import("./chat/surfaces/ConversationPaneHost")).RestorableConversationPaneHost,
}));

export function ChatPage(props: ChatPageProps) {
  return (
    <SidebarProvider>
      <ChatPageContent {...props} />
    </SidebarProvider>
  );
}
function ChatPageContent(props: ChatPageProps) {
  const {
    settings: directSettings,
    setSettings,
    resourceHost,
    imageStudioHost,
    onImageStudioWorkspaceChange,
    sttProviderOverride,
    getMcpSettings,
    getToolPolicies,
    context,
    setContext,
    onOpenSettings,
    onToggleTheme,
    appUpdate,
    onRunningConversationCountChange,
  } = props;
  const {
    settings,
    error: modelCatalogError,
    ready: modelCatalogReady,
  } = useKBrainCatalogSettings(directSettings);
  // Monaco reads NLS globals while the lazy editor module imports monaco-editor.
  setPreferredMonacoNlsLocale(settings.locale);
  // SSHManager rows name hosts by their configured name rather than the opaque id.
  rememberSshHostNames(settings.ssh.hosts);
  const effectiveTheme = resolveEffectiveTheme(settings.theme);
  const { t, locale } = useLocale();
  // 运行期思考档位补充（models.dev/thinkingLive）异步到达时借本订阅触发重绘：
  // buildBackgroundPaneBinding 在渲染期直接解析档位，靠组件重渲染周期跟进。
  useThinkingLiveVersion();
  // Ref arguments are evaluated on every render. Build the initial context
  // lazily so theme/sidebar updates never walk the entire conversation again.
  const [initialConversation] = useState(createConversationIdentity);
  const [initialConversationState] = useState(() => createConversationStateFromContext(context));
  const initialConversationRef = useRef(initialConversation);
  const initialConversationStateRef = useRef(initialConversationState);

  const [conversationState, setConversationState] = useState<ConversationViewState>(
    () => initialConversationStateRef.current,
  );
  const [compactionStatus, setCompactionStatus] = useState<CompactionStatus>({
    phase: "idle",
  });
  const [isSending, setIsSending] = useState(false);
  const [isImportingPastedText, setIsImportingPastedText] = useState(false);
  const isImportingPastedTextRef = useRef(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [hookWarning, setHookWarning] = useState<string | null>(null);
  const [currentConversationId, setCurrentConversationId] = useState<string>(
    () => initialConversationRef.current.conversationId,
  );
  // sessionId / createdAt / selectedModel 不再是页面级镜像 state:它们由
  // registry entry 派生(见 useChatPageRuntimeStore 调用后的
  // useConversationRuntimeEntrySnapshot),registry 是唯一写入方。
  const [runningConversationIds, setRunningConversationIds] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [conversationOpenState, setConversationOpenState] = useState<ConversationOpenState>({
    conversationId: "",
    phase: "idle",
    showOverlay: false,
    errorCode: null,
  });
  const { confirm: requestConfirmDialog, dialog: confirmDialog } = useConfirmDialog();

  const isAgentMode = isAgentExecutionMode(settings.system.executionMode);
  const kBrainBackendEnabled = isKBrainBackendEnabled();
  const isAgentDevExecutionMode = isAgentDevMode(settings.system.executionMode);
  const workdir = settings.system.workdir.trim();
  // The sidebar store owns all sidebar domain state (conversation list,
  // workdirs, running set); ChatPage only issues imperative calls and keeps a
  // few narrow selector subscriptions.
  const sidebarStore = useMemo(() => createSidebarStore(createGuiSidebarBackend()), []);
  useEffect(
    () =>
      subscribeHistoryImported(() => {
        void sidebarStore.refresh();
        void sidebarStore.refreshWorkdirs("fallback");
      }),
    [sidebarStore],
  );
  const startNewConversationActionRef = useRef<(options?: { workdir?: string }) => string>(
    () => "",
  );
  const prepareComposerForConversationChangeActionRef = useRef<() => void>(() => undefined);
  const {
    activeView,
    setActiveView,
    projectSettingsProject,
    setProjectSettingsProject,
    rightDockOpen,
    setRightDockOpen,
  } = useApplicationViewState<WorkspaceProject>();
  const {
    workspaceProjects,
    setActiveWorkspaceProjectId,
    missingWorkspaceProjectPathKeys,
    archivedWorkspaceProjectPathKeys,
    activeWorkspaceProject,
    activeWorkspaceProjectPath,
    sidebarScope,
    historyScopeKey,
    activateWorkspaceProject,
    activateConversationWorkspace,
    activateSearchConversationWorkspace,
    clearSearchConversationWorkspace,
    searchConversationWorkdir,
    handleSelectWorkspaceProject,
    handleNewConversationForProject,
    handleBrowseWorkspaceProjectInFileTree,
    ensureTunnelToolTab,
    ensureSshTunnelToolTab,
    handleBrowseWorkspaceProjectInSystemFileManager,
    handleOpenWorkspaceProjectInEditor,
    handleOpenCreateWorkspaceProject,
    workspaceCreateModalOpen,
    setWorkspaceCreateModalOpen,
    handleOpenWorkspaceFolder,
    handleDropWorkspaceFolders,
    handleCloneWorkspaceProject,
    handleOpenClonedWorkspace,
    handleOpenWorktree,
    workspaceProjectGroups,
    handleCreateWorkspaceGroup,
    handleRenameWorkspaceGroup,
    handleDeleteWorkspaceGroup,
    handleMoveWorkspaceProjectToGroup,
    handleToggleWorkspaceGroupCollapsed,
    handleLoadWorkspaceRemoteBranches,
    commitWorkspaceProjectRename,
    handleSetWorkspaceProjectPinned,
    handleSidebarProjectsCollapsedChange,
    handleSidebarRecentCollapsedChange,
  } = useWorkspaceProjects({
    settings,
    setSettings,
    sidebarStore,
    isAgentMode,
    workdir,
    t,
    setErrorMessage,
    setActiveView,
    setRightDockOpen,
    startNewConversationActionRef,
    prepareComposerForConversationChangeActionRef,
  });
  useEffect(() => {
    onImageStudioWorkspaceChange?.(activeWorkspaceProject?.path.trim() ?? workdir);
  }, [activeWorkspaceProject?.path, workdir, onImageStudioWorkspaceChange]);
  const [workspaceRootRevision, setWorkspaceRootRevision] = useState(0);
  const handleWorkspaceDirectoriesMounted = useCallback(() => {
    setWorkspaceRootRevision((revision) => revision + 1);
  }, []);
  useEffect(() => {
    sidebarStore.start();
    return () => {
      sidebarStore.stop();
    };
  }, [sidebarStore]);
  const sidebar = useSidebar();
  const sidebarOpen = sidebar.isMobile ? sidebar.openMobile : sidebar.open;
  const setSidebarOpen = sidebar.isMobile ? sidebar.setOpenMobile : sidebar.setOpen;
  const [conversationSearchRequestKey, setConversationSearchRequestKey] = useState(0);
  const { remoteRuntimeStatus, setRemoteRuntimeStatus } = useGatewayStatus({
    remote: settings.remote,
  });
  const tauriTunnelClient = useMemo<LocalTunnelClient>(() => createTauriTunnelClient(), []);
  // Composer hooks are created further down; the browser client reads them
  // through this ref so the client itself stays referentially stable.
  const embeddedBrowserComposerRef = useRef<{
    insertMarkdown: (markdown: string) => boolean;
    attachScreenshot: (screenshot: EmbeddedBrowserScreenshot) => Promise<boolean>;
  } | null>(null);
  const embeddedBrowserClient = useMemo<EmbeddedBrowserClient | null>(
    () =>
      isKBrainBrowserHost()
        ? null
        : createTauriEmbeddedBrowserClient({
            insertIntoComposer: (markdown) =>
              embeddedBrowserComposerRef.current?.insertMarkdown(markdown) ?? false,
            attachScreenshotToComposer: async (screenshot) =>
              (await embeddedBrowserComposerRef.current?.attachScreenshot(screenshot)) ?? false,
          }),
    [],
  );

  // The only page-level subscription to the sidebar list: ChatPage's own
  // render needs (draft detection, pending-item effect, workspace root).
  const historyItems = useSidebarSelector(sidebarStore, selectConversations);
  const mentionableConversations = useMemo(
    () => mentionableSidebarConversations(historyItems),
    [historyItems],
  );
  const conversationReferencesSupported = useKBrainConversationReferencesSupported();
  const sidebarConversationsById = useSidebarSelector(sidebarStore, (s) => s.byId);
  const {
    canShareHistory,
    shareBackendUrl,
    shareConversation,
    shareStatus,
    shareLoading,
    shareUpdating,
    shareError,
    sharedManagerOpen,
    setSharedManagerOpen,
    sharedManagerStatuses,
    sharedManagerLoadingIds,
    sharedManagerUpdatingIds,
    sharedManagerErrors,
    sharedManagerGatewayUrlLoading,
    sharedManagerShareOrigin,
    sharedManagerShareOriginPort,
    sharedHistoryItems,
    removeSharedHistoryItems,
    handleLoadSharedHistoryStatus,
    handleOpenShareModal,
    handleCloseShareModal,
    handleToggleHistoryShare,
    handleSetShareRedactToolContent,
    handleRefreshSharedHistoryStatuses,
    handleOpenSharedHistoryManager,
    handleDisableSharedHistory,
    handleSetSharedHistoryRedactToolContent,
  } = useSharedHistory({
    remoteSettings: settings.remote,
    remoteRuntimeStatus,
    setRemoteRuntimeStatus,
    sidebarStore,
    setErrorMessage,
  });

  const { availableSkills, skillsRootDir, refreshSkills } = useChatSkills({
    skillsEnabled: !kBrainBackendEnabled && settings.skills.enabled && isAgentMode,
    selectedSkillNames: settings.skills.selected,
    setSettings,
  });

  const transcriptItems = useMemo<RenderTimelineItem[]>(
    () => conversationState.transcript.items,
    [conversationState],
  );
  const loadComposerHistoryPrompts = useComposerHistoryPrompts(transcriptItems);
  const {
    activeConversationView,
    setActiveConversationView,
    viewForConversation,
    setConversationView,
  } = useConversationViewState(currentConversationId);
  const currentRequestContext = useMemo(
    () => buildRequestContext(conversationState),
    [conversationState],
  );
  const chatRuntimeHost = useMemo(() => createChatRuntimeHost(), []);

  const {
    hostRef: conversationPaneHostRef,
    composerRef,
    scrollFollowRef,
  } = useConversationPaneHostBridge();
  const composerBusyRef = useRef(false);
  const conversationLoadSequenceRef = useRef(0);
  const [subagentStores] = useState(createSubagentStoreManager);
  const subagentStoresRef = useRef(subagentStores);
  const previousSubagentRuntimeConversationRef = useRef(currentConversationId);
  const subagentWarmupSignatureRef = useRef("");
  const titleJobRef = useRef<{
    conversationId: string;
    promise: Promise<string | null>;
  } | null>(null);
  const previousHistoryIdsRef = useRef<Set<string>>(new Set());
  const previousHistoryScopeKeyRef = useRef(historyScopeKey);
  const currentConversationHistoryUpdatedAtRef = useRef<number | null>(null);
  const locallySyncedHistoryUpdatedAtRef = useRef(new Map<string, number>());
  const gatewayBridgeHistorySummaryRef = useRef(new Map<string, ChatHistorySummary>());
  const openInitialActionRef = useRef<
    (id: string, request?: ConversationOpenRequest) => Promise<"cache-hit" | "painted">
  >(async () => "painted");
  const hydrateConversationActionRef = useRef<(id: string) => Promise<void>>(async () => undefined);
  const loadEarlierHistoryActionRef = useRef<(id: string) => Promise<void>>(async () => undefined);
  const cleanupDeletedConversationActionRef = useRef<(id: string) => void>(() => undefined);
  const openController = useMemo(
    () =>
      createConversationOpenController({
        openInitial: (conversationId, request) =>
          openInitialActionRef.current(conversationId, request),
        onStateChange: setConversationOpenState,
      }),
    [],
  );
  const sendActionRef = useRef<SendChatAction>(async () => false);
  // WebUI 经 chat_queue compact_now 中继的手动压缩入口(useChatTurnQueue 消费)。
  const manualCompactActionRef = useRef<
    (request?: ManualCompactionRequest) => Promise<ManualCompactionResult>
  >(async () => ({ status: "skipped" }));
  const ensureGatewayBridgeConversationReadyRef = useRef<
    (id: string, options?: EnsureGatewayBridgeConversationReadyOptions) => Promise<string>
  >(async (id) => id.trim());
  const stopSendingActionRef = useRef<() => void>(() => undefined);
  const stopConversationActionRef = useRef<(conversationId: string) => void>(() => undefined);
  const {
    liveTranscriptStore,
    getConversationLiveTranscriptStore,
    getCompactionController,
    deleteConversationArtifacts,
    clearAbortSnapshot,
    captureAbortSnapshot,
    getAbortSnapshot,
    resetLiveTranscript,
    settleLiveTranscript,
    appendDraftAssistantText,
    batchLiveRoundsUpdate,
    updateToolStatus,
    updateRetryAttempts,
  } = useLiveTranscriptController({
    currentConversationId,
  });
  const isDraftConversation = !historyItems.some((item) => item.id === currentConversationId);
  const hasConversationReply = useHasConversationReply(
    transcriptItems,
    liveTranscriptStore,
    isDraftConversation,
  );
  const renderedConversationView = hasConversationReply ? activeConversationView : "conversation";
  const {
    queueGatewayBridgeEventForRequest,
    flushGatewayBridgeEventsForRequest,
    registerGatewayRunMirror,
    finishGatewayRunMirror,
  } = useGatewayRunMirrorCoordinator();

  // 用量环读数：运行中直读 TokenLedger（消息落定即更新，不逐帧估算流式
  // 文本，优先级与理由见 useContextUsageTokensSource 内注释）；账本无读数
  // 或空闲时用与 WebUI 同源的 deriveContextUsageTokens 倒扫历史项（运行中
  // 补上 live 尾部）。经订阅源直达环组件，读数变化只重渲染环本身而不回流
  // ChatPage。
  const contextUsageRingRunning = isSending || compactionStatus.phase === "running";
  const contextUsageTokensSource = useContextUsageTokensSource({
    isRunning: contextUsageRingRunning,
    conversationId: currentConversationId,
    transcriptItems,
    liveTranscriptStore,
    getCompactionController,
  });
  const {
    currentConversationIdRef,
    conversationRuntimeRegistry,
    conversationRuntimeCacheRef,
    conversationPersistenceCursorRef,
    buildRuntimeEntryFromVisibleState,
    syncVisibleConversationRuntime,
    updateConversationRuntimeEntry,
    isConversationRunning,
    setConversationAbortController,
    getConversationAbortController,
    requestConversationStop,
    getConversationStopRequestVersion,
    isConversationStopRequested,
    consumeConversationStop,
    setConversationStopHandler,
    clearConversationStopHandler,
    hasConversationStopHandler,
    requestActiveConversationStop,
    setConversationSendingState,
  } = useChatPageRuntimeStore({
    initialConversation: initialConversationRef.current,
    initialConversationState: initialConversationStateRef.current,
    currentConversationId,
    conversationState,
    compactionStatus,
    isSending,
    errorMessage,
    hookWarning,
    setConversationState,
    setCompactionStatus,
    setIsSending,
    setErrorMessage,
    setHookWarning,
    setRunningConversationIds,
  });
  // Registry-derived "current conversation" metadata: the runtime entry is
  // the single writer target, so these follow per-conversation updates (model
  // selection, gateway installs) without a mirrored page-level slot.
  const currentConversationRuntimeEntrySnapshot = useConversationRuntimeEntrySnapshot(
    conversationRuntimeRegistry,
    currentConversationId,
  );
  const currentConversationSessionId =
    currentConversationRuntimeEntrySnapshot?.sessionId ?? currentConversationId;
  const currentConversationCreatedAt =
    currentConversationRuntimeEntrySnapshot?.createdAt ?? initialConversationRef.current.createdAt;
  const currentConversationSelectedModel = currentConversationRuntimeEntrySnapshot?.selectedModel;
  // Reactive read of the *current* conversation's hydration phase. Hydration
  // itself is bucketed per conversation in the registry (two panes hydrating
  // at once never clobber each other); this is only the page-level view.
  const currentConversationHydrationPhase = useConversationHydrationPhase(
    conversationRuntimeRegistry.hydration,
    currentConversationId,
  );
  const handleLoadEarlierHistory = useCallback(
    () => loadEarlierHistoryActionRef.current(currentConversationIdRef.current),
    [currentConversationIdRef],
  );

  const {
    modelOptions,
    activeSelectedModel,
    selectedValue,
    hasModels,
    currentModelLabel,
    currentModelContextWindow,
    handleSelectModel,
    chatRuntimeReasoningOptions,
    chatRuntimeThinkingAlwaysOn,
    chatRuntimeControlsForCurrentProvider,
    handleChatRuntimeControlsChange,
  } = useChatModelSelection({
    settings,
    setSettings,
    t,
    sidebarStore,
    sidebarConversationsById,
    currentConversationId,
    currentConversationSelectedModel,
    currentConversationIdRef,
    conversationRuntimeCacheRef,
    updateConversationRuntimeEntry,
  });

  const projectToolTextGenerationClient = useProjectToolTextGenerationClient({
    settings,
    conversationRuntimeCacheRef,
    currentConversationIdRef,
    currentConversationSessionId,
  });

  function cancelConversationLoad() {
    conversationLoadSequenceRef.current += 1;
    // The sequence bump invalidated every in-flight load, so no bucket may
    // stay "hydrating". Failure marks stay: they describe a conversation that
    // truly failed and are cleared per-id by that conversation's retry.
    conversationRuntimeRegistry.hydration.clearAllHydrating();
  }

  const currentConversationPersistedCwd =
    historyItems.find((item) => item.id === currentConversationId)?.cwd?.trim() || "";
  const currentConversationRuntimeWorkdir =
    conversationRuntimeCacheRef.current.get(currentConversationId)?.workdir?.trim() || "";
  const displayedConversationWorkdir =
    currentConversationPersistedCwd ||
    currentConversationRuntimeWorkdir ||
    (searchConversationWorkdir === ""
      ? ""
      : isAgentMode
        ? activeWorkspaceProjectPath || workdir
        : "");
  const searchMentionableConversations = useCallback(
    (query: string) =>
      searchMentionConversations({
        query,
        currentConversationId,
        currentWorkdir: displayedConversationWorkdir,
      }),
    [currentConversationId, displayedConversationWorkdir],
  );
  const activeWorkspaceResources = useMemo(
    () => resolveWorkspaceResources(settings, displayedConversationWorkdir),
    [displayedConversationWorkdir, settings],
  );
  const skillsEnabled =
    !kBrainBackendEnabled && activeWorkspaceResources.skillsEnabled && isAgentMode;
  const selectedSkillNames = useMemo(
    () => (skillsEnabled ? activeWorkspaceResources.skillNames : []),
    [activeWorkspaceResources.skillNames, skillsEnabled],
  );
  const { enabledComposerSkills: localComposerSkills, codeReviewSkill } = useComposerSkillSelection(
    availableSkills,
    selectedSkillNames,
    skillsEnabled,
  );
  // K-brain 模式关掉了前端的本地技能发现；输入框改从 K-brain 读取已启用的技能。
  const kBrainComposerSkills = useKBrainComposerSkills(
    kBrainBackendEnabled && isAgentMode,
    displayedConversationWorkdir,
  );
  const enabledComposerSkills = kBrainBackendEnabled ? kBrainComposerSkills : localComposerSkills;
  const mentionApps = useMentionApps(
    activeWorkspaceResources.mcpServers,
    isAgentMode && !kBrainBackendEnabled,
  );
  const terminalProjectPath = isAgentMode ? activeWorkspaceProjectPath.trim() : "";
  const terminalProjectPathKey = terminalProjectPath
    ? workspaceProjectPathKey(terminalProjectPath)
    : "";
  const {
    terminalSessions,
    setTerminalSessions,
    terminalSessionsLoaded,
    handleRightDockSessionsChange,
    verifyTerminalSessionAlive,
  } = useProjectTerminals({
    terminalProjectPathKey,
    requestConfirmDialog,
    t,
    setErrorMessage,
  });
  // 被工作台 Pane 租用的会话从 Right Dock 的终端 tab 中隐藏(终端任一时刻只
  // 出现在一个宿主里);Pane 关闭(Detach)释放租约后自动回归 dock。SSH overlay
  // 的 shell tab 仍用该集合做视口占位互斥。
  const leasedTerminalSessionIds = useSyncExternalStore(
    terminalPaneLease.subscribe,
    terminalPaneLease.leasedSessionIds,
  );
  const leasedDockSessionIds = useMemo(
    () => (leasedTerminalSessionIds.length > 0 ? new Set(leasedTerminalSessionIds) : undefined),
    [leasedTerminalSessionIds],
  );
  // 顶栏 dock 折叠按钮的计数徽标:只数还留在 dock 里的会话。拖入画板的
  // 终端已在画板可见,徽标再计入会与 dock 内 tab 数对不上。
  const projectTerminalSessions = useMemo(
    () =>
      terminalProjectPathKey
        ? terminalSessions.filter(
            (session) =>
              terminalSessionBelongsToProject(session, terminalProjectPathKey) &&
              !leasedDockSessionIds?.has(session.id),
          )
        : [],
    [leasedDockSessionIds, terminalProjectPathKey, terminalSessions],
  );
  const terminalSessionsRef = useRef(terminalSessions);
  terminalSessionsRef.current = terminalSessions;
  const {
    rightDockProjectState,
    rightDockFileTreeState,
    rightDockFileTreeOpen,
    associatedSshHostIds,
    handleChatTranscriptWidthChange,
    handleRightDockWidthChange,
    handleRightDockProjectStateChange,
    handleRightDockFileTreeStateChange,
    handleSshProjectHostIdsChange,
  } = useRightDockSettings({ settings, setSettings, terminalProjectPathKey });
  // 项目工具区（终端 / 文件树 / Git 审查 / SSH 隧道 / 内网穿透）全部依赖桌面
  // 宿主命令（`terminal_*`、`fs_*`、`git_*`、`gateway_tunnel_*`），K-brain 后端
  // 没有对应路由。浏览器宿主里整区标记为不可用并给出本地化原因，避免每个入口
  // 各自把内部诊断顶到面板上。
  const projectToolsUserDisabledMessage = !isAgentMode
    ? t("projectTools.agentModeRequired")
    : !terminalProjectPath
      ? t("projectTools.projectRequired")
      : undefined;
  const projectToolsDisabledMessage =
    projectToolsUserDisabledMessage ??
    (isKBrainBrowserHost() ? t("projectTools.desktopHostRequired") : undefined);
  // 头部按钮只在"用户自己可以解决"的状态下禁用；浏览器宿主的桌面能力缺失保持
  // 可点开，面板里逐项显示本地化原因，避免按钮像坏掉了。
  // 终端比其余项目工具更严格：桌面宿主里它也只在 Agent 项目模式下可用，
  // 因此直接沿用整区判定（浏览器宿主已在上面返回桌面端提示）。
  const terminalDisabledMessage = projectToolsDisabledMessage;
  // 内网穿透由桌面端网关执行（`gateway_tunnel_*`），浏览器宿主没有这条通路。
  const tunnelEnabled = !isKBrainBrowserHost() && settings.remote.enableWebTunnels === true;
  const projectToolTunnelClient = isAgentMode && !isKBrainBrowserHost() ? tauriTunnelClient : null;
  const tunnelDisabledMessage = isKBrainBrowserHost()
    ? t("projectTools.desktopHostRequired")
    : !settings.remote.enableWebTunnels
      ? t("projectTools.tunnelWebDisabled")
      : undefined;
  const {
    handleRightDockInsertFileMention,
    handleRightDockInsertCommitMention,
    handleRightDockInsertGitFileMention,
    handleRightDockInsertComposerSegments,
    handleInsertCodeMention,
    handleEmptyStateSuggestion,
  } = useComposerActions(composerRef);
  const handleRightDockInsertCodeReviewSkill = useInsertCodeReviewSkill({
    composerRef,
    codeReviewSkill,
    setSettings,
  });
  const workspaceOverlays = useWorkspaceOverlays({
    terminalProjectPath,
    terminalProjectPathKey,
    rightDockFileTreeOpen,
  });
  const {
    handleOpenWorkspaceFile,
    handleOpenSshTerminal,
    openWorkspaceEditorFile,
    openWorkspaceFilePreview,
  } = workspaceOverlays;
  const {
    gitReviewFocusRequest,
    handleGitReviewFocusRequestHandled,
    handleChangedFileReveal,
    changedFilesActions,
  } = useChangedFilesActions({
    terminalProjectPathKey,
    setRightDockOpen,
    setSettings,
    onOpenFile: handleOpenWorkspaceFile,
  });
  // Local runner running-state → sidebar store: diff transitions so sidebar
  // dots (and running workdir keys) include local runs immediately; remote
  // runs arrive through the store's own event subscription.
  const previousSidebarRunningPatchIdsRef = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const previous = previousSidebarRunningPatchIdsRef.current;
    previousSidebarRunningPatchIdsRef.current = runningConversationIds;
    for (const conversationId of runningConversationIds) {
      if (!previous.has(conversationId)) {
        sidebarStore.applyRunningPatch({
          conversationId,
          running: true,
          workdir: conversationRuntimeCacheRef.current.get(conversationId)?.workdir,
        });
      }
    }
    for (const conversationId of previous) {
      if (!runningConversationIds.has(conversationId)) {
        sidebarStore.applyRunningPatch({ conversationId, running: false });
      }
    }
  }, [conversationRuntimeCacheRef, runningConversationIds, sidebarStore]);

  const { addNotify } = useNotifyToasts({
    errorMessage: errorMessage ?? modelCatalogError,
    hookWarning,
    compactionStatus,
  });

  const notifyChatFileLinkError = useCallback(
    (message: string) => addNotify("error", message),
    [addNotify],
  );
  // 语音输入失败（麦克风不可用等）以 toast 提示，不占用输入框区域。
  const handleSttError = useCallback((message: string) => addNotify("error", message), [addNotify]);
  const handleOpenChatFileLink = useChatFileLinkNavigation({
    conversationId: currentConversationId,
    conversationWorkdir: displayedConversationWorkdir,
    terminalProjectPathKey,
    notifyError: notifyChatFileLinkError,
    onRevealInFileTree: handleChangedFileReveal,
    openWorkspaceEditorFile,
    openWorkspaceFilePreview,
  });
  const trajectoryHost = useMemo(
    () => createTauriTrajectoryHost(handleOpenChatFileLink),
    [handleOpenChatFileLink],
  );

  const {
    isUploadingFiles,
    pendingUploadedFiles,
    getPendingUploadsForConversation,
    setPendingUploadsForConversation,
    pickReadableFiles,
    importReadableFilePaths,
    importReadableFiles,
    removePendingUpload,
    replacePendingUpload,
  } = usePendingUploads({
    isAgentMode,
    workdir: displayedConversationWorkdir,
    conversationId: currentConversationId,
    uploadStore: conversationRuntimeRegistry.uploads,
    currentConversationIdRef,
    composerRef,
    setErrorMessage,
    addNotify,
  });
  embeddedBrowserComposerRef.current = {
    insertMarkdown: (markdown) =>
      handleRightDockInsertComposerSegments([{ type: "text", text: markdown }]),
    attachScreenshot: async (screenshot) => {
      // Uploads land in the conversation workdir, so this needs agent mode
      // with a project (the same rule as pasting an image).
      if (!isAgentMode || !displayedConversationWorkdir.trim()) return false;
      const file = new File([base64ToBytes(screenshot.data)], embeddedBrowserScreenshotFileName(), {
        type: "image/png",
      });
      await importReadableFiles([file]);
      composerRef.current?.focus();
      return true;
    },
  };
  function resetVisibleTransientState(targetConversationId = currentConversationIdRef.current) {
    if (currentConversationIdRef.current !== targetConversationId) {
      return;
    }
    scrollFollowRef.current?.saveReadingPosition?.();
    composerRef.current?.clear();
    setPendingUploadsForConversation(targetConversationId, []);
    setErrorMessage(null);
    setHookWarning(null);
    // This also runs before switching away: do not move the old viewport
    // before TranscriptList snapshots its reading position. Manual sends
    // own their explicit stickToBottom call in useSendChatTurn.
  }

  const composerDraftCacheRef = useRef(conversationRuntimeRegistry.drafts);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The optional conversation defaults to the latest id stored in the stable ref.
  const cacheActiveComposerDraft = useCallback(
    (conversationId = currentConversationIdRef.current) => {
      const key = conversationId.trim();
      const draft = composerRef.current?.getDraft();
      if (!key || !draft || draft.isEmpty || !draft.text.trim()) {
        conversationRuntimeRegistry.drafts.delete(key);
        return;
      }
      conversationRuntimeRegistry.drafts.set(key, draft);
    },
    [composerRef, conversationRuntimeRegistry],
  );
  const prepareComposerForConversationChange = useCallback(() => {
    cacheActiveComposerDraft();
  }, [cacheActiveComposerDraft]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: The optional conversation defaults to the latest id stored in the stable ref.
  const clearCachedComposerDraft = useCallback(
    (conversationId = currentConversationIdRef.current) => {
      conversationRuntimeRegistry.drafts.delete(conversationId);
    },
    [conversationRuntimeRegistry],
  );
  const deleteCachedComposerDraftState = clearCachedComposerDraft;

  prepareComposerForConversationChangeActionRef.current = prepareComposerForConversationChange;

  const {
    queuedChatTurnsRef,
    queuedChatTurnEditSlotRef,
    setQueuedChatTurnsState,
    publishChatQueueSnapshots,
    collectChatQueueSnapshotConversationIds,
    stopSending,
    stopConversation,
    enqueueCurrentComposerTurn,
    enqueueComposerTurnForConversation,
    requestQueuedChatTurnProcessing,
    runQueuedTurnNow,
    moveQueuedTurnUp,
    editQueuedTurn,
    removeQueuedTurn,
    shouldQueueGatewayChatRequest,
    enqueueGatewayChatRequest,
  } = useChatTurnQueue({
    settings,
    currentConversationId,
    queueStore: conversationRuntimeRegistry.queue,
    currentConversationIdRef,
    conversationRuntimeCacheRef,
    buildRuntimeEntryFromVisibleState,
    isConversationRunning,
    runningConversationIds,
    getConversationAbortController,
    setConversationAbortController,
    setConversationSendingState,
    requestConversationStop,
    getConversationStopRequestVersion,
    isConversationStopRequested,
    consumeConversationStop,
    hasConversationStopHandler,
    requestActiveConversationStop,
    getConversationLiveTranscriptStore,
    captureAbortSnapshot,
    updateToolStatus,
    composerRef,
    pendingUploadedFiles,
    setPendingUploadsForConversation,
    clearCachedComposerDraft,
    displayedConversationWorkdir,
    sendActionRef,
    manualCompactActionRef,
  });
  stopConversationActionRef.current = stopConversation;

  // 对话式计划审批(对齐 Codex):计划提交即终止规划 run,用户以消息或按钮
  // 回应。批准 = 关 plan 开关 + 暂存执行续轮;退回 = 反馈暂存为普通用户消息。
  // 两者都走"暂存 → run 消失后冲刷"路径:send 在会话恰在发送/加载时会拒绝
  // (返回 false),直发会静默丢消息——冲刷按结果重新暂存,直到真正发出。
  // 卡片按钮、输入框批准短语、WebUI plan_decision 三个入口共用这两条路径。
  const pendingPlanContinuationsRef = useRef(new Map<string, string>());
  const pendingPlanFeedbackRef = useRef(new Map<string, string>());
  const planDecisionSendsInFlightRef = useRef(new Set<string>());
  const planDecisionRetryCountsRef = useRef(new Map<string, number>());
  // handleSend 点击时采样(该回调刻意不依赖 settings):短语批准只在 plan 开关
  // 仍开着时生效,防止被弃置的陈旧待决计划之后被一句"好的/ok"意外复活。
  const planModeEnabledRef = useRef(false);
  planModeEnabledRef.current = settings.chatRuntimeControls.planModeEnabled === true;
  const [planContinuationVersion, setPlanContinuationVersion] = useState(0);
  useEffect(() => {
    registerPlanDecisionHandlers({
      onApprove: ({ conversationId }) => {
        setSettings((prev) =>
          prev.chatRuntimeControls.planModeEnabled
            ? {
                ...prev,
                chatRuntimeControls: {
                  ...prev.chatRuntimeControls,
                  planModeEnabled: false,
                },
              }
            : prev,
        );
        pendingPlanContinuationsRef.current.set(conversationId, t("chat.planMode.executePrompt"));
        planDecisionRetryCountsRef.current.delete(conversationId);
        setPlanContinuationVersion((version) => version + 1);
      },
      onReject: ({ conversationId, feedback }) => {
        pendingPlanFeedbackRef.current.set(conversationId, feedback);
        planDecisionRetryCountsRef.current.delete(conversationId);
        setPlanContinuationVersion((version) => version + 1);
      },
    });
    return () => registerPlanDecisionHandlers(null);
  }, [setSettings, t]);
  // 冲刷暂存的计划应答消息(规划 run 已"提交即终止",但打断/排队等场景下会话
  // 可能仍在发送):
  // - 退回反馈:会话空闲即发(模型留在 plan mode 修订);
  // - 执行续轮:还需 plan 开关已关(settings 已 flush,避免续轮又被"只能收紧"
  //   合并锁回只读)。
  // send 返回 false / 抛错时重新暂存;运行集变化(run 结束)是主要重试信号,
  // 另排一次短延迟兜底 bump(覆盖 hydrating 等与运行集无关的拒绝)。兜底限次:
  // 永久性失败(会话加载失败等)不得退化成秒级重试死循环——超限后消息仍留在
  // 暂存 map,由下一次运行集变化或新应答触发再试。in-flight 集防并发重复发送。
  // biome-ignore lint/correctness/useExhaustiveDependencies: planContinuationVersion 是刻意的重跑触发器(应答写入 ref 后 bump)
  useEffect(() => {
    const scheduleFlushRetry = (conversationId: string) => {
      const attempts = planDecisionRetryCountsRef.current.get(conversationId) ?? 0;
      if (attempts >= 5) return;
      planDecisionRetryCountsRef.current.set(conversationId, attempts + 1);
      window.setTimeout(() => setPlanContinuationVersion((version) => version + 1), 1_000);
    };
    const flushPlanSends = (
      store: Map<string, string>,
      buildOverrides: (conversationId: string, text: string) => Parameters<SendChatAction>[0],
    ) => {
      for (const [conversationId, text] of store) {
        if (runningConversationIds.has(conversationId)) continue;
        if (planDecisionSendsInFlightRef.current.has(conversationId)) continue;
        planDecisionSendsInFlightRef.current.add(conversationId);
        store.delete(conversationId);
        void sendActionRef
          .current(buildOverrides(conversationId, text))
          .then((accepted) => {
            // 竞态失败(会话恰在发送/加载)时重新暂存并排一次兜底重试;期间若
            // 有更新的同会话应答入了 map,保留新值。
            if (accepted) {
              planDecisionRetryCountsRef.current.delete(conversationId);
            } else if (!store.has(conversationId)) {
              store.set(conversationId, text);
              scheduleFlushRetry(conversationId);
            }
          })
          .catch((error) => {
            console.warn("plan decision message send failed", error);
            if (!store.has(conversationId)) {
              store.set(conversationId, text);
              scheduleFlushRetry(conversationId);
            }
          })
          .finally(() => {
            planDecisionSendsInFlightRef.current.delete(conversationId);
          });
      }
    };
    flushPlanSends(pendingPlanFeedbackRef.current, (conversationId, feedback) => ({
      conversationIdOverride: conversationId,
      textOverride: feedback,
      preserveComposerOnStart: true,
    }));
    if (settings.chatRuntimeControls.planModeEnabled) return;
    flushPlanSends(pendingPlanContinuationsRef.current, (conversationId, prompt) => ({
      conversationIdOverride: conversationId,
      textOverride: prompt,
      preserveComposerOnStart: true,
      runtimeControlsOverride: {
        ...settings.chatRuntimeControls,
        planModeEnabled: false,
      },
    }));
  }, [planContinuationVersion, runningConversationIds, settings.chatRuntimeControls]);

  // Queue snapshots publish on queue mutation only; after a gateway
  // reconnect (new session) the gateway's in-memory queue view is empty, so
  // republish the current queue for every conversation that has one.
  // biome-ignore lint/correctness/useExhaustiveDependencies: connection identity intentionally drives the republish
  useEffect(() => {
    if (!canShareHistory) {
      return;
    }
    publishChatQueueSnapshots(
      collectChatQueueSnapshotConversationIds(queuedChatTurnsRef.current, [
        currentConversationIdRef.current,
      ]),
    );
  }, [canShareHistory, remoteRuntimeStatus.connectedSince, remoteRuntimeStatus.sessionId]);

  const deleteConversationLocalCaches = useCallback(
    (conversationId: string) => {
      const key = conversationId.trim();
      if (!key) return;
      deleteCachedComposerDraftState(key);
      locallySyncedHistoryUpdatedAtRef.current.delete(key);
      gatewayBridgeHistorySummaryRef.current.delete(key);
      setPendingUploadsForConversation(key, []);
      skillMentionInjection.dispose(key);
      deleteConversationArtifacts(key);
      setQueuedChatTurnsState((current) => removeQueuedChatTurnsForConversation(current, key));
    },
    [
      deleteCachedComposerDraftState,
      deleteConversationArtifacts,
      setPendingUploadsForConversation,
      setQueuedChatTurnsState,
    ],
  );

  // 会话瞬态交互的统一 prune 清理:本页与 useConversationHistoryActions 两条
  // prune 路径共用,保证生命周期裁决一致。计划审批刻意不在此列——待决计划的
  // 设计就是跨 run 存活(规划 run 提交即终止),空闲运行时缓存被逐出不等于会话
  // 销毁,回到会话后卡片必须仍可批准;真正删除会话时才连批准态一起清(见
  // handleConversationDeleted)。MCP 激活集清了只损失一次重新检索,可清。
  const cancelConversationTransientInteractions = useCallback((conversationId: string) => {
    cancelPendingAskUserQuestionsForConversation(conversationId);
    cancelPendingToolApprovalsForConversation(conversationId);
    clearMcpToolActivation(conversationId);
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: Queue and runtime maps are mutable registries intentionally sampled at prune time through refs.
  const pruneIdleConversationCaches = useCallback(
    (extraKeepIds: Iterable<string> = []) => {
      const queuedConversationIds = getQueuedConversationIds(queuedChatTurnsRef.current);
      pruneIdleConversationRuntimeCaches({
        runtimeCache: conversationRuntimeCacheRef.current,
        persistenceCursors: conversationPersistenceCursorRef.current,
        keepConversationIds: [
          currentConversationIdRef.current,
          ...extraKeepIds,
          ...queuedConversationIds,
        ],
        isConversationRunning,
        onPruneConversation: (conversationId) => {
          deleteConversationLocalCaches(conversationId);
          subagentStoresRef.current.dispose(conversationId);
          cancelConversationTransientInteractions(conversationId);
          clarifyRunnersRef.current.delete(conversationId);
        },
      });
    },
    [
      conversationRuntimeCacheRef,
      currentConversationIdRef,
      deleteConversationLocalCaches,
      isConversationRunning,
      conversationPersistenceCursorRef,
      cancelConversationTransientInteractions,
    ],
  );

  const markLocalHistorySnapshotSynced = useCallback(
    (conversationId: string, updatedAt: number) => {
      const key = conversationId.trim();
      if (!key) {
        return;
      }
      if (updatedAt < 0) {
        locallySyncedHistoryUpdatedAtRef.current.delete(key);
        if (currentConversationIdRef.current === key) {
          const currentItem = sidebarStore.peek(key);
          currentConversationHistoryUpdatedAtRef.current =
            currentItem && !currentItem.isPending ? currentItem.updatedAt : null;
        }
        return;
      }
      const previous = locallySyncedHistoryUpdatedAtRef.current.get(key);
      if (previous === undefined || previous === Number.MAX_SAFE_INTEGER || updatedAt > previous) {
        locallySyncedHistoryUpdatedAtRef.current.set(key, updatedAt);
      }
      if (currentConversationIdRef.current === key) {
        const currentSyncedAt = currentConversationHistoryUpdatedAtRef.current ?? 0;
        currentConversationHistoryUpdatedAtRef.current =
          currentSyncedAt === Number.MAX_SAFE_INTEGER || updatedAt === Number.MAX_SAFE_INTEGER
            ? updatedAt
            : Math.max(currentSyncedAt, updatedAt);
      }
    },
    [currentConversationIdRef, sidebarStore],
  );

  const {
    startNewConversation,
    openInitial: openConversationInitial,
    hydrateInBackground: hydrateConversationInBackground,
    loadEarlier: loadEarlierConversationHistory,
    replaceConversationAtMessage,
    cleanupDeletedConversation,
    persistConversation,
    reloadConversation,
  } = useConversationHistoryActions({
    conversationState,
    currentConversationIdRef,
    conversationRuntimeCacheRef,
    conversationPersistenceCursorRef,
    markLocalHistorySnapshotSynced,
    isConversationRunning,
    conversationLoadSequenceRef,
    sidebarStore,
    titleJobRef,
    t,
    buildRuntimeEntryFromVisibleState,
    syncVisibleConversationRuntime,
    updateConversationRuntimeEntry,
    cancelConversationLoad,
    resetVisibleTransientState,
    deleteConversationArtifacts: deleteConversationLocalCaches,
    disposeSubagentsForConversation: (conversationId) => {
      subagentStoresRef.current.dispose(conversationId);
    },
    cancelConversationTransientInteractions,
    cancelPlanDecisionsForConversation: (conversationId) => {
      pendingPlanContinuationsRef.current.delete(conversationId);
      pendingPlanFeedbackRef.current.delete(conversationId);
      planDecisionRetryCountsRef.current.delete(conversationId);
      cancelPendingPlanDecisionsForConversation(conversationId);
    },
    getDefaultNewConversationWorkdir: () =>
      isAgentMode ? activeWorkspaceProjectPath || undefined : undefined,
    resolveConversationSelectedModel: (json) =>
      normalizeSelectedModelForProviders(parseSelectedModelJson(json), settings.customProviders),
    setCurrentConversationId,
    setErrorMessage,
    hydration: conversationRuntimeRegistry.hydration,
  });

  startNewConversationActionRef.current = startNewConversation;
  openInitialActionRef.current = openConversationInitial;
  hydrateConversationActionRef.current = hydrateConversationInBackground;
  loadEarlierHistoryActionRef.current = loadEarlierConversationHistory;
  cleanupDeletedConversationActionRef.current = cleanupDeletedConversation;

  const {
    handleRemoveWorkspaceProject,
    handleArchiveWorkspaceProject,
    handleUnarchiveWorkspaceProject,
    handleWorktreeRemoved,
  } = useWorkspaceProjectRemoval({
    settings,
    setSettings,
    t,
    requestConfirmDialog,
    setErrorMessage,
    sidebarStore,
    workspaceProjects,
    archivedWorkspaceProjectPathKeys,
    activeWorkspaceProject,
    activateWorkspaceProject,
    setActiveWorkspaceProjectId,
    terminalProjectPathKey,
    setTerminalSessions,
    setRightDockOpen,
    displayedConversationWorkdir,
    startNewConversationActionRef,
  });

  // biome-ignore lint/correctness/useExhaustiveDependencies: Runtime and persistence registries are intentionally sampled through refs when the visible workspace inputs change.
  useEffect(() => {
    const nextWorkdir = activeWorkspaceProjectPath.trim();
    if (!isAgentMode || !nextWorkdir) {
      return;
    }
    const conversationId = currentConversationIdRef.current.trim();
    if (!conversationId || isSending || isConversationRunning(conversationId)) {
      return;
    }
    if (conversationState.meta.totalMessageCount > 0 || pendingUploadedFiles.length > 0) {
      return;
    }
    if (conversationPersistenceCursorRef.current.has(conversationId)) {
      return;
    }
    const historyItem = sidebarStore.peek(conversationId);
    if (historyItem && !historyItem.isPending) {
      return;
    }
    const currentWorkdir =
      conversationRuntimeCacheRef.current.get(conversationId)?.workdir?.trim() || "";
    if (currentWorkdir === nextWorkdir) {
      return;
    }
    updateConversationRuntimeEntry(conversationId, (prev) => ({
      ...prev,
      workdir: nextWorkdir,
    }));
  }, [
    activeWorkspaceProjectPath,
    conversationState.meta.totalMessageCount,
    isAgentMode,
    isConversationRunning,
    isSending,
    pendingUploadedFiles.length,
    sidebarStore,
    updateConversationRuntimeEntry,
  ]);

  const handleConversationCwdChanged = useCallback(
    (conversationId: string, cwd: string) => {
      syncMovedConversationRuntimeWorkdir({
        conversationId,
        cwd,
        runtimeCache: conversationRuntimeCacheRef.current,
        isConversationRunning,
        updateConversationRuntimeEntry,
      });
    },
    [conversationRuntimeCacheRef, isConversationRunning, updateConversationRuntimeEntry],
  );

  useEffect(() => {
    if (kBrainBackendEnabled) return;
    const previous = previousSubagentRuntimeConversationRef.current;
    if (previous && previous !== currentConversationId) {
      subagentStoresRef.current.dispose(previous);
    }
    previousSubagentRuntimeConversationRef.current = currentConversationId;

    const currentHistoryItem = historyItems.find(
      (item) => item.id === currentConversationId && !item.isPending,
    );
    if (!currentConversationId || !currentHistoryItem) return;

    const agentSignature = settings.agents
      .map((template) => `${template.id}:${template.name}:${template.prompt.length}`)
      .join("|");
    const warmupSignature = `${currentConversationId}:${currentHistoryItem.updatedAt}:${agentSignature}`;
    if (subagentWarmupSignatureRef.current === warmupSignature) return;
    subagentWarmupSignatureRef.current = warmupSignature;
    subagentStoresRef.current.warmup(currentConversationId);
  }, [currentConversationId, historyItems, settings.agents, kBrainBackendEnabled]);

  useEffect(
    () => () => {
      subagentStoresRef.current.disposeAll();
    },
    [],
  );

  const { ensureGatewayBridgeConversationReady } = useGatewayBridgeReadiness({
    settings,
    conversationState,
    currentConversationIdRef,
    conversationRuntimeCacheRef,
    conversationPersistenceCursorRef,
    syncVisibleConversationRuntime,
    isConversationRunning,
    sidebarStore,
    gatewayBridgeHistorySummaryRef,
    hydration: conversationRuntimeRegistry.hydration,
  });

  ensureGatewayBridgeConversationReadyRef.current = ensureGatewayBridgeConversationReady;

  useEffect(() => {
    currentConversationIdRef.current = currentConversationId;
    // Per-conversation pending uploads are restored inside usePendingUploads
    // when its conversationId param changes.
  }, [currentConversationId, currentConversationIdRef]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The runtime cache is a mutable registry sampled when the visible conversation summary inputs change.
  useEffect(() => {
    const currentItem = historyItems.find((item) => item.id === currentConversationId);
    if (currentItem) {
      return;
    }

    if (!currentConversationId || (!isSending && !isConversationRunning(currentConversationId))) {
      return;
    }

    const runtimeEntry = conversationRuntimeCacheRef.current.get(currentConversationId);
    const currentState = runtimeEntry?.state ?? conversationState;
    const fallbackTitle = buildFallbackConversationTitle(
      getFirstUserMessageText(buildRequestContext(currentState)),
    );
    const providerId =
      activeSelectedModel?.customProviderId ??
      sidebarStore.peek(currentConversationId)?.providerId ??
      "pending";
    const model =
      activeSelectedModel?.model ?? sidebarStore.peek(currentConversationId)?.model ?? "pending";

    const pendingConversationTitle = t("chat.pendingTitle");
    const pendingItem = createPendingHistoryItem({
      conversationId: currentConversationId,
      title:
        fallbackTitle && fallbackTitle !== pendingConversationTitle
          ? fallbackTitle
          : pendingConversationTitle,
      providerId,
      model,
      sessionId: currentConversationSessionId,
      cwd: displayedConversationWorkdir || undefined,
      createdAt: currentConversationCreatedAt,
      updatedAt: Date.now(),
    });
    // 会话不属于当前工作区作用域时（例如流式进行中切换了工作区），不往
    // 侧栏强插 pending 行：它本就不该出现在新工作区的列表里，反复重插
    // 会与作用域过滤互相打架，形成无限更新循环导致页面崩溃。
    if (!conversationMatchesScope(pendingItem, sidebarScope)) {
      return;
    }
    sidebarStore.upsertLocal(pendingItem);
  }, [
    conversationState,
    currentConversationCreatedAt,
    currentConversationId,
    currentConversationSessionId,
    historyItems,
    isConversationRunning,
    isSending,
    activeSelectedModel,
    displayedConversationWorkdir,
    sidebarScope,
    sidebarStore,
    t,
  ]);

  useEffect(() => {
    const currentItem = sidebarStore.peek(currentConversationId);
    currentConversationHistoryUpdatedAtRef.current =
      currentItem && !currentItem.isPending ? currentItem.updatedAt : null;
  }, [currentConversationId, sidebarStore]);

  useEffect(() => {
    const previousIds = previousHistoryIdsRef.current;
    const nextIds = new Set(historyItems.map((item) => item.id));
    if (previousHistoryScopeKeyRef.current !== historyScopeKey) {
      previousHistoryIdsRef.current = nextIds;
      previousHistoryScopeKeyRef.current = historyScopeKey;
      return;
    }
    const currentConversationWasPersisted = previousIds.has(currentConversationId);
    const currentConversationExists = nextIds.has(currentConversationId);

    if (
      currentConversationId &&
      currentConversationWasPersisted &&
      !currentConversationExists &&
      !isSending
    ) {
      startNewConversationActionRef.current();
    }

    previousHistoryIdsRef.current = nextIds;
  }, [currentConversationId, historyItems, historyScopeKey, isSending]);

  const externalRunConversationIdsRef = useRef(new Set<string>());

  // biome-ignore lint/correctness/useExhaustiveDependencies: Composer content is sampled through its ref; the effect is driven by persisted snapshot changes and run state.
  useEffect(() => {
    const currentItem = historyItems.find((item) => item.id === currentConversationId);
    if (!currentItem || currentItem.isPending) {
      return;
    }

    const lastSyncedUpdatedAt = currentConversationHistoryUpdatedAtRef.current;
    const isFirstPersistedSnapshot = lastSyncedUpdatedAt === null;
    if (!isFirstPersistedSnapshot && currentItem.updatedAt <= lastSyncedUpdatedAt) {
      return;
    }

    if (
      isSending ||
      isConversationRunning(currentConversationId) ||
      currentConversationHydrationPhase !== null ||
      composerBusyRef.current ||
      pendingUploadedFiles.length > 0
    ) {
      return;
    }

    if (composerRef.current?.hasContent()) {
      return;
    }

    currentConversationHistoryUpdatedAtRef.current = currentItem.updatedAt;
    // A turn running in another process (kn) moved the snapshot. The warm
    // persistence cursor would make the open a cache hit on the stale
    // transcript, so drop it and re-read; keep refreshing through the final
    // snapshot that clears the run.
    if (
      currentItem.externalRun ||
      externalRunConversationIdsRef.current.has(currentConversationId)
    ) {
      conversationPersistenceCursorRef.current.delete(currentConversationId);
      // Subagents that turn starts are saved as it goes; re-list them so their
      // cards fill in (those still running are then polled until they end).
      void loadKBrainSubagents(currentConversationId);
    }
    if (currentItem.externalRun) {
      externalRunConversationIdsRef.current.add(currentConversationId);
    } else {
      externalRunConversationIdsRef.current.delete(currentConversationId);
    }
    openController.open(currentConversationId);
  }, [
    currentConversationId,
    currentConversationHydrationPhase,
    historyItems,
    isConversationRunning,
    isSending,
    openController,
    pendingUploadedFiles,
  ]);

  useEffect(() => {
    setContext(currentRequestContext);
  }, [currentRequestContext, setContext]);

  const { send } = useSendChatTurn({
    settings,
    workspaceProjects,
    setSettings,
    getMcpSettings,
    getToolPolicies,
    t,
    setErrorMessage,
    sidebarStore,
    titleJobRef,
    chatRuntimeHost,
    subagentStoresRef,
    scrollFollowRef,
    composerRef,
    composerDraftCacheRef,
    clearCachedComposerDraft,
    resetVisibleTransientState,
    isImportingPastedTextRef,
    setIsImportingPastedText,
    hydration: conversationRuntimeRegistry.hydration,
    currentConversationIdRef,
    conversationRuntimeCacheRef,
    buildRuntimeEntryFromVisibleState,
    updateConversationRuntimeEntry,
    setConversationAbortController,
    getConversationStopRequestVersion,
    isConversationStopRequested,
    consumeConversationStop,
    setConversationStopHandler,
    clearConversationStopHandler,
    setConversationSendingState,
    pendingUploadedFiles,
    getPendingUploadsForConversation,
    setPendingUploadsForConversation,
    getConversationLiveTranscriptStore,
    clearAbortSnapshot,
    getAbortSnapshot,
    resetLiveTranscript,
    settleLiveTranscript,
    appendDraftAssistantText,
    batchLiveRoundsUpdate,
    updateToolStatus,
    updateRetryAttempts,
    queueGatewayBridgeEventForRequest,
    flushGatewayBridgeEventsForRequest,
    registerGatewayRunMirror,
    finishGatewayRunMirror,
    gatewayBridgeHistorySummaryRef,
    availableSkills,
    skillsRootDir,
    refreshSkills,
    ensureTunnelToolTab,
    ensureSshTunnelToolTab,
    persistConversation,
    replaceConversationAtMessage,
    pruneIdleConversationCaches,
    requestQueuedChatTurnProcessing,
  });

  sendActionRef.current = send;
  stopSendingActionRef.current = stopSending;

  useGatewayBridgeListeners({
    currentConversationIdRef,
    conversationRuntimeCacheRef,
    ensureGatewayBridgeConversationReadyRef,
    sendActionRef,
    queueGatewayBridgeEventForRequest,
    shouldQueueGatewayChatRequest,
    enqueueGatewayChatRequest,
    isConversationRunning,
    isQueuedTurnEditOpen: (conversationId) =>
      queuedChatTurnEditSlotRef.current?.conversationId === conversationId.trim(),
    getConversationAbortController,
    requestConversationStop,
    requestActiveConversationStop,
    consumeConversationStop,
    runGatewayClarifyTurn: async (messages, selection, runtimeControls, onTextDelta) => {
      const provider = settings.customProviders.find((p) => p.id === selection.providerId);
      if (!provider) {
        throw new Error(`clarify provider not found: ${selection.providerId}`);
      }
      const guiSelection = {
        selectedModel: {
          customProviderId: provider.id,
          model: selection.model,
        },
        provider,
        providerId: provider.type,
        model: selection.model,
      };
      return createGuiClarifyRunner(
        () => guiSelection,
        () => createProviderRuntimeConfig(provider, selection.model, runtimeControls),
      )(messages, new AbortController().signal, onTextDelta);
    },
  });

  const handleManualCompact = useManualCompaction({
    onCompleted: async (conversationId) => {
      await hydrateConversationActionRef.current(conversationId);
    },
  });
  manualCompactActionRef.current = handleManualCompact;
  const conversationSurfaceProject = useMemo(
    () => ({
      projectId: activeWorkspaceProject?.id ?? `conversation:${currentConversationId}`,
      projectPathKey: displayedConversationWorkdir || `conversation:${currentConversationId}`,
    }),
    [activeWorkspaceProject?.id, currentConversationId, displayedConversationWorkdir],
  );
  // Shared by the current-conversation controller and every background pane
  // controller: all actions route by explicit conversationId through refs.
  // biome-ignore lint/correctness/useExhaustiveDependencies: Controller methods deliberately route through latest-action refs; the runtime registry itself is stable for the page lifetime.
  const conversationControllerActions = useMemo<ConversationControllerActions>(
    () => ({
      async hydrate({ conversationId }) {
        if (conversationId === currentConversationIdRef.current) {
          await openInitialActionRef.current(conversationId);
        } else {
          await hydrateConversationActionRef.current(conversationId);
        }
      },
      async send({ conversationId, draft }) {
        // Uploads must come from the target conversation's own store — the
        // page-level pending list belongs to the focused conversation and
        // would cross-attach on a background send.
        const uploads = conversationRuntimeRegistry.uploads.getSnapshot(conversationId).slice();
        const accepted = await sendActionRef.current({
          conversationIdOverride: conversationId,
          composerDraftOverride: draft,
          uploadedFilesOverride: uploads,
        });
        if (accepted) {
          conversationRuntimeRegistry.uploads.set(conversationId, []);
        }
      },
      stop({ conversationId }) {
        stopConversationActionRef.current(conversationId);
      },
      async compact({ conversationId }) {
        await manualCompactActionRef.current({ conversationId });
      },
      async retry({ conversationId }) {
        if (conversationId === currentConversationIdRef.current) {
          await openInitialActionRef.current(conversationId);
        } else {
          await hydrateConversationActionRef.current(conversationId);
        }
      },
    }),
    [],
  );
  const conversationSurfaceController = useMemo(
    () =>
      createConversationSurfaceController({
        conversationId: currentConversationId,
        project: conversationSurfaceProject,
        registry: conversationRuntimeRegistry,
        actions: conversationControllerActions,
      }),
    [
      conversationControllerActions,
      conversationRuntimeRegistry,
      conversationSurfaceProject,
      currentConversationId,
    ],
  );
  useEffect(
    () => () => {
      conversationSurfaceController.dispose();
    },
    [conversationSurfaceController],
  );

  const handleSelectExecutionMode = useCallback(
    (mode: "text" | "tools") =>
      setSettings((prev) => updateExecutionModeFromChatSelection(prev, mode)),
    [setSettings],
  );

  const handleToggleSidebar = sidebar.toggleSidebar;

  const handleNewConversation = useCallback(() => {
    if (!isAgentMode || activeWorkspaceProjectPath) clearSearchConversationWorkspace();
    openController.cancel();
    prepareComposerForConversationChange();
    startNewConversationActionRef.current({
      workdir: isAgentMode ? activeWorkspaceProjectPath || undefined : undefined,
    });
  }, [
    activeWorkspaceProjectPath,
    clearSearchConversationWorkspace,
    isAgentMode,
    openController,
    prepareComposerForConversationChange,
  ]);

  // 动作总线（Rust `app:action`）里 ChatPage 拥有的动作在下方统一监听
  // （handleSelectConversation 定义之后）；这里先备好 ref 镜像。
  const handleNewConversationRef = useRef(handleNewConversation);
  handleNewConversationRef.current = handleNewConversation;

  // ---- 输入框“/”指令宿主 ----
  // 目录、目标和 /loop 都由 K-brain 提供；这里只把“发送一轮”接到 send。宿主引用
  // 只随会话与工作目录变化（输入框按引用重新拉指令目录），读数经 ref 取最新值。
  // reloadConversation 每次渲染都是新引用；宿主经 ref 调用，保持宿主引用稳定。
  const reloadConversationLatestRef = useRef(reloadConversation);
  reloadConversationLatestRef.current = reloadConversation;
  // 会话忙时普通消息会入队，指令轮次不入队：发送前据此报错，输入框保留草稿。
  const isComposerConversationBusy = (conversationId: string) =>
    Boolean(conversationId) &&
    (isConversationRunning(conversationId) ||
      conversationRuntimeCacheRef.current.get(conversationId)?.isSending === true);
  const isComposerDraftReserved = (conversationId: string) =>
    queuedChatTurnEditSlotRef.current?.conversationId === conversationId;
  const composerCommandLatestRef = useRef({
    handleSelectModel,
    isBusy: isComposerConversationBusy,
    isDraftReserved: isComposerDraftReserved,
    getCurrentConversationId: () => currentConversationIdRef.current.trim(),
    modelOptions,
    runtimeControls: settings.chatRuntimeControls,
  });
  composerCommandLatestRef.current = {
    handleSelectModel,
    isBusy: isComposerConversationBusy,
    isDraftReserved: isComposerDraftReserved,
    getCurrentConversationId: () => currentConversationIdRef.current.trim(),
    modelOptions,
    runtimeControls: settings.chatRuntimeControls,
  };
  const kBrainClient = useMemo(
    () => (kBrainBackendEnabled ? createKBrainClient() : undefined),
    [kBrainBackendEnabled],
  );
  const watchedKBrainSessionId = kBrainBackendEnabled
    ? getKBrainSessionId(currentConversationId)
    : undefined;
  useEffect(() => {
    if (!kBrainClient || !watchedKBrainSessionId) return;
    const conversationId = currentConversationId;
    return watchKBrainHistory(kBrainClient, watchedKBrainSessionId, () => {
      void sidebarStore.refresh();
      // Return the promise so failed reconciliation is retried on reconnect even
      // if the backend revision stays unchanged during the outage.
      return reloadConversationLatestRef.current(conversationId, { onlyIfIdle: true });
    });
  }, [watchedKBrainSessionId, currentConversationId, kBrainClient, sidebarStore]);
  useEffect(() => {
    if (!kBrainClient || !watchedKBrainSessionId || isSending) return;
    // History notifications received during streaming are deliberately deferred.
    // Reconcile again as soon as the local turn has released the runtime.
    let disposed = false;
    let retry: ReturnType<typeof setTimeout> | undefined;
    const reconcile = () => {
      void reloadConversationLatestRef
        .current(currentConversationId, { onlyIfIdle: true })
        .catch(() => {
          if (!disposed) retry = setTimeout(reconcile, 2_000);
        });
    };
    reconcile();
    return () => {
      disposed = true;
      clearTimeout(retry);
    };
  }, [currentConversationId, isSending, kBrainClient, watchedKBrainSessionId]);
  const folderTrustClient = useMemo(
    () => (kBrainBackendEnabled ? createKBrainFolderTrustClient() : undefined),
    [kBrainBackendEnabled],
  );
  // null until known; the guide's startup decision waits for it.
  const [onboardingAutoStart, setOnboardingAutoStart] = useState<boolean | null>(null);
  useEffect(() => {
    let cancelled = false;
    void resolveOnboardingAutoStart(import.meta.env.VITE_LIVEAGENT_SKIP_ONBOARDING).then(
      (enabled) => {
        if (!cancelled) setOnboardingAutoStart(enabled);
      },
    );
    return () => {
      cancelled = true;
    };
  }, []);
  const onboardingWorkspace = useMemo(
    () => ({
      onAddWorkspace: handleOpenClonedWorkspace,
      trustClient: folderTrustClient,
      onOpenProjectSettings: (path: string) => {
        const key = workspaceProjectPathKey(path);
        const project = workspaceProjects.find(
          (candidate) => workspaceProjectPathKey(candidate.path) === key,
        );
        if (project) setProjectSettingsProject(project);
      },
    }),
    [folderTrustClient, handleOpenClonedWorkspace, setProjectSettingsProject, workspaceProjects],
  );
  const [folderTrustRevision, setFolderTrustRevision] = useState(0);
  useEffect(
    () =>
      subscribeKBrainFolderTrustChanged(() => {
        // Project slash commands follow folder trust. New host references make
        // every composer refetch its command catalog right away.
        backgroundComposerCommandHostsRef.current.clear();
        setFolderTrustRevision((revision) => revision + 1);
      }),
    [],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: folderTrustRevision renews the host so the composer refetches trust-gated project commands.
  const composerCommandHost = useMemo<ComposerCommandHost>(
    () =>
      createGuiComposerCommandHost({
        t,
        client: kBrainClient,
        getKBrainSessionId: () => getKBrainSessionId(currentConversationId),
        onGoalState: (state) => publishGoalState(currentConversationId, state),
        reloadConversation: () => reloadConversationLatestRef.current(currentConversationId),
        getWorkdir: () => displayedConversationWorkdir,
        getRuntimeControls: () => composerCommandLatestRef.current.runtimeControls,
        isDraftReserved: () => {
          const latest = composerCommandLatestRef.current;
          return latest.isDraftReserved(latest.getCurrentConversationId());
        },
        sendTurn: async (text, command, options) => {
          const latest = composerCommandLatestRef.current;
          if (latest.isBusy(latest.getCurrentConversationId())) {
            throw new Error(t("chat.commands.busy"));
          }
          const accepted = await sendActionRef.current({
            // 带上草稿时按普通草稿发送：会话引用、大段粘贴导入与附件都照常处理。
            ...(options?.draft ? { composerDraftOverride: options.draft } : { textOverride: text }),
            composerCommand: command,
            ...(options?.runtimeControls
              ? { runtimeControlsOverride: options.runtimeControls }
              : {}),
          });
          // false（开始前被拒）由宿主转成错误，草稿放回输入框。
          return accepted;
        },
        compact: () => manualCompactActionRef.current({ conversationId: currentConversationId }),
        getModelOptions: () => composerCommandLatestRef.current.modelOptions,
        selectModel: (selection) => composerCommandLatestRef.current.handleSelectModel(selection),
      }),
    [currentConversationId, displayedConversationWorkdir, folderTrustRevision, kBrainClient, t],
  );

  const activeViewRef = useRef(activeView);
  activeViewRef.current = activeView;
  const isDraftConversationRef = useRef(isDraftConversation);
  isDraftConversationRef.current = isDraftConversation;

  const handleSelectConversation = useCallback(
    (id: string, options?: ConversationOpenOptions) => {
      const targetConversationId = id.trim();
      if (!targetConversationId) {
        return;
      }
      if (options?.source === "search") {
        openController.open(targetConversationId, {
          source: "search",
          afterCommit: options.afterCommit,
          beforeCommit: (conversation) => {
            activateSearchConversationWorkspace(conversation.cwd);
            sidebarStore.upsertLocal(conversation, { reveal: true });
            prepareComposerForConversationChange();
          },
        });
      } else {
        prepareComposerForConversationChange();
        // 侧栏会话树跨工作空间点选:会话提交后再把它所属的工作空间置为
        // 当前,右侧 dock(文件树/终端/Git)随 activeWorkspaceProjectPath
        // 切到该工作空间根目录(#787)。必须等 afterCommit——先切工作空间
        // 会让侧栏作用域先行刷新,旧的当前会话从列表消失会触发
        // "会话被删"兜底新建草稿,反把这次打开顶掉(表现为要点两次)。
        openController.open(targetConversationId, {
          afterCommit: () => {
            if (!isAgentMode) return;
            const targetWorkdir =
              conversationRuntimeCacheRef.current.get(targetConversationId)?.workdir?.trim() ||
              sidebarStore.peek(targetConversationId)?.cwd?.trim() ||
              "";
            activateConversationWorkspace(targetWorkdir);
          },
        });
      }
    },
    [
      activateConversationWorkspace,
      activateSearchConversationWorkspace,
      conversationRuntimeCacheRef,
      isAgentMode,
      openController,
      prepareComposerForConversationChange,
      sidebarStore,
    ],
  );

  // 托盘/快捷键动作参数的 ref 镜像：监听 effect 是 []-dep，闭包内一律
  // 经 ref 取最新值（handleSelectWorkspaceProject 等依赖 settings，不稳定）。
  const [unreadConversationStore] = useState(createUnreadConversationStore);
  const sidebarRunningConversationIds = useSidebarSelector(
    sidebarStore,
    selectRunningConversationIds,
  );
  useEffect(() => {
    onRunningConversationCountChange?.(sidebarRunningConversationIds.size);
  }, [onRunningConversationCountChange, sidebarRunningConversationIds.size]);
  useEffect(
    () => () => {
      onRunningConversationCountChange?.(0);
    },
    [onRunningConversationCountChange],
  );
  const appActionParamsRef = useRef({
    handleSelectConversation,
    handleSelectWorkspaceProject,
    stopConversation,
    consumeConversationStop,
    isConversationRunning,
    workspaceProjects,
    sidebarRunningConversationIds,
    addNotify,
    t,
  });
  appActionParamsRef.current = {
    handleSelectConversation,
    handleSelectWorkspaceProject,
    stopConversation,
    consumeConversationStop,
    isConversationRunning,
    workspaceProjects,
    sidebarRunningConversationIds,
    addNotify,
    t,
  };

  useEffect(() => {
    // 单个会话的停止：完整序列在 stopConversation（stop intent + 队列取消 +
    // abort + force 清理）。未停到任何东西且会话未运行时必须消费掉 stop
    // intent，否则该会话下一次 send 会被静默吞掉（同 gateway:chat-cancel 守卫）。
    const stopConversationRun = (conversationId: string) => {
      cancelManualCompaction(conversationId);
      const params = appActionParamsRef.current;
      const stopped = params.stopConversation(conversationId);
      if (!stopped && !params.isConversationRunning(conversationId)) {
        params.consumeConversationStop(conversationId);
      }
    };

    let cancelled = false;
    let unlisten: (() => void) | null = null;
    let unlistenFeedback: (() => void) | null = null;

    // Rust 直连动作的结果反馈（目前只有托盘的 cron 启用开关）：toast 呈现，
    // 任务名从 automation store 现查（可能已被删除，回退显示 id）。
    // 勾选态本身经 automation:cron-changed → store → 托盘同步 effect 刷新。
    listen<{
      action: string;
      id?: string;
      ok: boolean;
      error?: string;
      value?: string;
    }>("app:action-feedback", (event) => {
      const params = appActionParamsRef.current;
      if (event.payload.action !== "toggle-cron-task") {
        return;
      }
      const taskId = event.payload.id ?? "";
      const task = getAutomationState().cron.tasks.find((entry) => entry.id === taskId);
      const name = task?.name.trim() || taskId;
      if (event.payload.ok) {
        const messageKey =
          event.payload.value === "enabled" ? "tray.cronEnabled" : "tray.cronDisabled";
        params.addNotify("success", params.t(messageKey).replace("{name}", name));
      } else {
        params.addNotify(
          "error",
          params
            .t("tray.cronToggleFailed")
            .replace("{name}", name)
            .replace("{error}", event.payload.error ?? ""),
        );
      }
    })
      .then((nextUnlisten) => {
        if (cancelled) {
          nextUnlisten();
          return;
        }
        unlistenFeedback = nextUnlisten;
      })
      .catch(() => {
        // 非 Tauri 环境忽略。
      });

    listen<{ action: string; id?: string; value?: string }>("app:action", (event) => {
      const params = appActionParamsRef.current;
      switch (event.payload.action) {
        case "new-chat": {
          const wasInHub = activeViewRef.current !== "chat";
          setActiveView("chat");
          // 与侧栏"新建对话"一致：从 Hub 返回且当前已是空白草稿会话时直接复用。
          if (!wasInHub || !isDraftConversationRef.current) {
            handleNewConversationRef.current();
          }
          // 视图与会话切换渲染完成后再聚焦输入框。
          window.requestAnimationFrame(() => {
            window.requestAnimationFrame(() => {
              composerRef.current?.focus();
            });
          });
          break;
        }
        case "search-conversations": {
          setActiveView("chat");
          setConversationSearchRequestKey((requestKey) => requestKey + 1);
          break;
        }
        case "open-conversation": {
          const conversationId = event.payload.id?.trim();
          if (!conversationId) break;
          setActiveView("chat");
          params.handleSelectConversation(conversationId);
          break;
        }
        case "view-all-conversations": {
          setActiveView("chat");
          setSidebarOpen(true);
          break;
        }
        case "switch-workspace": {
          const projectId = event.payload.id?.trim();
          if (!projectId) break;
          const project = params.workspaceProjects.find((entry) => entry.id === projectId);
          // 菜单可能滞后于项目列表；找不到就静默忽略。
          if (project) {
            setActiveView("chat");
            void params.handleSelectWorkspaceProject(project);
          }
          break;
        }
        case "stop-run": {
          const conversationId = event.payload.id?.trim();
          if (conversationId) {
            stopConversationRun(conversationId);
          }
          break;
        }
        case "stop-all-runs": {
          for (const conversationId of params.sidebarRunningConversationIds) {
            stopConversationRun(conversationId);
          }
          break;
        }
        default:
          break;
      }
    })
      .then((nextUnlisten) => {
        if (cancelled) {
          nextUnlisten();
          return;
        }
        unlisten = nextUnlisten;
      })
      .catch(() => {
        // 非 Tauri 环境忽略。
      });
    return () => {
      cancelled = true;
      if (unlisten) {
        unlisten();
      }
      if (unlistenFeedback) {
        unlistenFeedback();
      }
    };
  }, [composerRef, setActiveView, setSidebarOpen]);

  // 托盘菜单同步：任一输入变化即重建模型推送（syncTrayMenu 内部按 JSON 签名
  // 去抖），300ms 尾随防抖吸收流式期间侧栏 upsert 引起的高频变化。
  // 注：全局快捷键绑定存 localStorage 无订阅，在模型构建时现读——改绑后
  // 回显会在下一次模型级变化时跟上。
  const trayPrefs = useTrayPrefs();
  const automationState = useAutomation();
  useEffect(() => {
    const timer = window.setTimeout(() => {
      void syncTrayMenu(
        buildTrayMenuModel({
          locale: settings.locale,
          theme: settings.theme,
          conversations: historyItems,
          runningConversationIds: sidebarRunningConversationIds,
          workspaceProjects,
          activeWorkspaceProjectId: activeWorkspaceProject?.id,
          archivedWorkspaceProjectPaths: settings.system.archivedWorkspaceProjectPaths,
          cronTasks: automationState.cron.tasks,
          remote: settings.remote,
          gatewayOnline: remoteRuntimeStatus.online,
          prefs: trayPrefs,
        }),
      );
    }, 300);
    return () => window.clearTimeout(timer);
  }, [
    settings.locale,
    settings.theme,
    historyItems,
    sidebarRunningConversationIds,
    workspaceProjects,
    activeWorkspaceProject,
    settings.system.archivedWorkspaceProjectPaths,
    automationState.cron.tasks,
    settings.remote,
    remoteRuntimeStatus.online,
    trayPrefs,
  ]);

  // Called by the sidebar container after the store confirmed a deletion:
  // evict local caches, replace the visible conversation when it was the
  // deleted one, and drop the row from the shared-history list.
  const handleConversationDeleted = useCallback(
    (id: string) => {
      cleanupDeletedConversationActionRef.current(id);
      removeSharedHistoryItems([id]);
    },
    [removeSharedHistoryItems],
  );

  // biome-ignore lint/correctness/useExhaustiveDependencies: Runtime/edit state is intentionally sampled through refs at click time.
  const handleSend = useCallback(() => {
    const conversationId = currentConversationIdRef.current.trim();
    const runtimeEntry = conversationRuntimeCacheRef.current.get(conversationId);
    // kn holds this session's run lease; K-brain would refuse the run with 409.
    if (conversationId && sidebarStore.peek(conversationId)?.externalRun) {
      return;
    }
    if (queuedChatTurnEditSlotRef.current?.conversationId === conversationId) {
      if (enqueueCurrentComposerTurn("edit")) {
        requestQueuedChatTurnProcessing(conversationId);
      }
      return;
    }
    // 对话式计划审批:会话有待决计划时,纯批准短语("同意/开始/ok"等)即批准
    // (等同点卡片按钮);其他输入就是普通消息(修改意见),照常发送——规划 run
    // 已结束,消息直接开启新一轮 plan mode 修订,不经队列。
    // 短语批准要求 plan 开关仍开着:正常流程中提交后开关保持开启(批准才关);
    // 用户手动关掉 pill 即视为弃置当前计划,之后的"好的/ok"是普通消息,不得
    // 把陈旧计划复活成执行续轮。显式批准仍可走卡片按钮(不受开关限制)。
    if (conversationId && planModeEnabledRef.current) {
      const pendingPlan = getPendingPlanForConversation(conversationId);
      if (pendingPlan) {
        const text = composerRef.current?.getText().trim() ?? "";
        // Pending comments make it a revision request, never a bare approval.
        const hasComments = (composerRef.current?.getComments().length ?? 0) > 0;
        if (text && !hasComments && isPlanApprovalMessage(text)) {
          const outcome = answerPlanDecision(
            pendingPlan.toolCallId,
            { decision: "approve" },
            { conversationId },
          );
          if (outcome.ok) {
            composerRef.current?.clear();
            return;
          }
        }
      }
    }
    if (conversationId && (isConversationRunning(conversationId) || runtimeEntry?.isSending)) {
      enqueueCurrentComposerTurn("end");
      return;
    }
    void sendActionRef.current();
  }, [
    composerRef,
    enqueueCurrentComposerTurn,
    isConversationRunning,
    requestQueuedChatTurnProcessing,
    sidebarStore,
  ]);

  const handleComposerBusyChange = useCallback((isBusy: boolean) => {
    composerBusyRef.current = isBusy;
  }, []);

  const currentConversationWorkspaceRoot = (() => {
    const currentItem = historyItems.find((item) => item.id === currentConversationId);
    const persistedCwd = currentItem?.cwd?.trim();
    if (persistedCwd) return persistedCwd;
    return displayedConversationWorkdir || undefined;
  })();
  const isCompactionRunning = compactionStatus.phase === "running";
  const isConversationHydrating = currentConversationHydrationPhase === "hydrating";
  const isConversationHydrationFailed = currentConversationHydrationPhase === "failed";
  const currentExternalRun = historyItems.find(
    (item) => item.id === currentConversationId,
  )?.externalRun;
  const composerPlaceholder = currentExternalRun
    ? t("chat.externalRunPlaceholder").replace("{client}", currentExternalRun.client)
    : isCompactionRunning
      ? t("chat.compactingContextWait")
      : isConversationHydrating
        ? t("chat.hydrating")
        : isConversationHydrationFailed
          ? t("chat.hydrationFailed")
          : enabledComposerSkills.length > 0
            ? t("chat.inputHintWithSkills")
            : t("chat.inputHint");
  const isComposerInputDisabled =
    Boolean(currentExternalRun) ||
    isCompactionRunning ||
    isConversationHydrating ||
    isConversationHydrationFailed ||
    isImportingPastedText ||
    isUploadingFiles;
  const canDropUpload =
    isAgentMode && Boolean(displayedConversationWorkdir.trim()) && !isComposerInputDisabled;
  const fileDropTitle = canDropUpload
    ? t("chat.upload.dropReady")
    : !isAgentMode
      ? t("chat.upload.onlyInTools")
      : !displayedConversationWorkdir.trim()
        ? t("chat.upload.requireWorkdir")
        : t("chat.upload.dropBusy");
  const fileDropDescription = canDropUpload
    ? t("chat.upload.dropHint")
    : t("chat.upload.dropDisabledHint");
  const fileDropLimitHint = t("chat.upload.dropLimit").replace("{max}", String(MAX_UPLOAD_FILES));
  const resolveNativeUploadConversationTarget = useCallback(
    (conversationId: string) => {
      const key = conversationId.trim();
      if (!key) return null;
      const persistedWorkdir = sidebarConversationsById.get(key)?.cwd?.trim() || "";
      const runtimeWorkdir = conversationRuntimeCacheRef.current.get(key)?.workdir?.trim() || "";
      const targetWorkdir =
        persistedWorkdir ||
        runtimeWorkdir ||
        (key === currentConversationIdRef.current ? displayedConversationWorkdir.trim() : "");
      if (!targetWorkdir) return null;
      const targetProjectPathKey = workspaceProjectPathKey(targetWorkdir);
      const project = workspaceProjects.find(
        (entry) => workspaceProjectPathKey(entry.path) === targetProjectPathKey,
      );
      return { conversationId: key, workdir: targetWorkdir, project };
    },
    [
      conversationRuntimeCacheRef,
      currentConversationIdRef,
      displayedConversationWorkdir,
      sidebarConversationsById,
      workspaceProjects,
    ],
  );
  const { importUploadZonePaths } = useUploadZoneDrop({
    isAgentMode,
    canDropUpload,
    fileDropTitle,
    activeWorkspaceProject,
    importReadableFilePaths,
    resolveConversationTarget: resolveNativeUploadConversationTarget,
    addNotify,
    setErrorMessage,
    t,
    onWorkspaceDirectoriesMounted: handleWorkspaceDirectoriesMounted,
  });
  const pickWorkspaceFolder = useCallback(
    async (targetConversationId?: string, initialWorkdir?: string) => {
      try {
        const selected = await invoke<string | null>("system_pick_folder", {
          initial_workdir:
            initialWorkdir?.trim() || displayedConversationWorkdir.trim() || undefined,
        });
        const folderPath = selected?.trim();
        if (!folderPath) return;
        await importUploadZonePaths([folderPath], targetConversationId);
      } catch (error) {
        setErrorMessage(asErrorMessage(error, t("chat.workspaceMountDropFailed")));
      }
    },
    [displayedConversationWorkdir, importUploadZonePaths, t],
  );
  // Late-bound hover focus keeps visual feedback and keyboard context aligned.
  // The final upload owner is read directly from the composer under the drop
  // point, so routing never depends on this asynchronous focus transition.
  const workbenchNativeDropHoverRef = useRef<(point: { x: number; y: number } | null) => void>(
    () => undefined,
  );
  const { isFileDropActive, isWorkspaceFolderDropActive } = useTauriFileDrop({
    importUploadZonePaths,
    importWorkspaceFolderPaths: handleDropWorkspaceFolders,
    onDropPositionChange: useCallback(
      (point: { x: number; y: number } | null) => workbenchNativeDropHoverRef.current(point),
      [],
    ),
  });

  const handleEditResendError = useCallback((error: unknown) => {
    setErrorMessage(error instanceof Error ? error.message : String(error));
  }, []);
  const { handleResendFromEdit } = useEditResend({
    isSending,
    isConversationHydrating,
    isConversationHydrationFailed,
    currentConversationIdRef,
    onError: handleEditResendError,
    sendActionRef,
  });

  const { branchPendingMessageId, handleBranchConversation } = useBranchConversation({
    currentConversationIdRef,
    isSending,
    isConversationHydrating,
    isConversationHydrationFailed,
    sidebarStore,
    handleSelectConversation,
    reloadConversation,
    setErrorMessage,
    t,
  });

  // 提示词澄清执行器（按会话缓存）：ChatComposerBar 是 memo 组件，runner 的
  // identity 必须跨渲染稳定。背景 Pane 的 binding 在普通函数里逐 Pane 构建
  // （Pane 数量随布局变化），不能在里面 useMemo，故用 ref 缓存 + 惰性 getter：
  // 每轮澄清调用时才解析当前设置与会话模型，中途切模型下一轮即生效。
  const clarifySettingsRef = useRef(settings);
  clarifySettingsRef.current = settings;
  const clarifyRunnersRef = useRef(new Map<string, RunClarifyTurn>());
  const getConversationClarifyRunner = useCallback(
    (conversationId: string): RunClarifyTurn => {
      let runner = clarifyRunnersRef.current.get(conversationId);
      if (!runner) {
        // 设置里的「澄清对话模型」优先；未选或失效时回退本会话当前模型。
        const resolveClarifySelection = () =>
          resolvePromptClarifyModelSelection(clarifySettingsRef.current) ??
          resolveEffectiveChatModelSelection({
            settings: clarifySettingsRef.current,
            conversationSelectedModel:
              conversationRuntimeRegistry.getSnapshot(conversationId)?.selectedModel ?? undefined,
          });
        runner = createGuiClarifyRunner(resolveClarifySelection, () => {
          const selection = resolveClarifySelection();
          return createProviderRuntimeConfig(
            selection.provider,
            selection.model,
            applyConversationThinking(
              clarifySettingsRef.current.chatRuntimeControls,
              selection.selectedModel,
            ),
          );
        });
        clarifyRunnersRef.current.set(conversationId, runner);
      }
      return runner;
    },
    [conversationRuntimeRegistry],
  );

  // Full-featured binding for the pane hosting the page's current
  // conversation; it is the only pane wired to page-level composer bridging,
  // uploads, native drop and usage telemetry.
  const currentPaneRunning = isConversationRunning(currentConversationId);
  const primaryPaneBinding = useMemo<ConversationPaneBinding>(
    () => ({
      controller: conversationSurfaceController,
      changedFilesActions,
      checkpointRewind: {
        project: activeWorkspaceProject ?? null,
        disabled: !currentConversationId || isSending,
        onRewound: (info) => {
          // 显式回退通知:让用户明确知道工作区刚被回退过。文件工具缓存
          // 无需手动失效——注册表与 fileState 每用户轮都会重建。
          //
          // 已知残留:压缩摘要里的 fileLedger 是持久化在历史里的,不随轮次
          // 重建,回退后仍会列出那些路径。账本语义是"曾被触碰的路径",不断言
          // 当前内容,所以不算失真;真正会过时的是摘要正文里模型写的完成情况,
          // 那要改写已落库的摘要才能修,不在本功能范围内。
          const notice = formatCheckpointRewoundNotification(info, locale);
          addNotify(notice.level, notice.message);
        },
      },
      isConversationRunning: currentPaneRunning,
      fileDrop: {
        active: isFileDropActive,
        canDropUpload,
        title: fileDropTitle,
        description: fileDropDescription,
        limitHint: fileDropLimitHint,
      },
      // 每个会话独立保存视图；当前 Pane 使用页面级实时数据渲染自己的轨迹。
      trajectory: {
        active: renderedConversationView === "trajectory",
        renderContent: () => (
          <ConversationTrajectorySurface
            conversationId={currentConversationId}
            host={trajectoryHost}
            transcriptItems={transcriptItems}
            liveTranscriptStore={liveTranscriptStore}
            workdir={displayedConversationWorkdir}
            hasMoreMessages={conversationState.transcript.hasMoreBefore}
            loadEarlierMessages={handleLoadEarlierHistory}
          />
        ),
      },
      transcript: {
        workspaceRoot: currentConversationWorkspaceRoot,
        gitClient: tauriGitClient,
        hasModels,
        onLoadEarlierHistory: handleLoadEarlierHistory,
        isHistorySwitching: conversationOpenState.showOverlay,
        showUsage: isAgentDevExecutionMode,
        usageContextWindow: currentModelContextWindow,
        liveTranscriptStore,
        contentWidth: settings.customSettings.chatTranscript.width,
        onContentWidthChange: handleChatTranscriptWidthChange,
        onOpenFileLink: handleOpenChatFileLink,
        onResendFromEdit: handleResendFromEdit,
        onBranchConversation:
          isConversationHydrating || isConversationHydrationFailed
            ? undefined
            : handleBranchConversation,
        branchPendingMessageId,
        onOpenSettings,
        onSuggestionSelect: handleEmptyStateSuggestion,
      },
      composer: {
        surface: "desktop",
        conversationId: currentConversationId,
        isUploadingFiles,
        isInputDisabled: isComposerInputDisabled,
        // 麦克风在开启语音输入后显示；点击设置卡片会立即切换当前供应商。
        sttSessionKey: currentConversationId,
        sttProvider: settings.stt.enabled
          ? (sttProviderOverride ?? settings.stt.provider ?? "tencent_cloud")
          : null,
        sttProviderConfigured:
          settings.stt.providers[sttProviderOverride ?? settings.stt.provider ?? "tencent_cloud"]
            ?.configured,
        sttTransport: desktopSttTransport,
        onSttError: handleSttError,
        inputPlaceholder: composerPlaceholder,
        workdir: displayedConversationWorkdir,
        enabledSkills: enabledComposerSkills,
        mentionableConversations,
        searchMentionableConversations,
        conversationReferencesSupported,
        mentionApps,
        executionMode: settings.system.executionMode,
        hasModels,
        currentModelLabel,
        modelOptions,
        selectedValue,
        chatRuntimeControls: chatRuntimeControlsForCurrentProvider,
        commandSafetyMode: settings.system.commandSafetyMode,
        onCommandSafetyModeChange: (mode) =>
          setSettings((prev) =>
            prev.system.commandSafetyMode === mode
              ? prev
              : updateSystem(prev, { commandSafetyMode: mode }),
          ),
        reasoningOptions: chatRuntimeReasoningOptions,
        thinkingAlwaysOn: chatRuntimeThinkingAlwaysOn,
        contextUsageTokensSource,
        contextWindow: currentModelContextWindow,
        contextDisplayMode: settings.customSettings.composerContextDisplay,
        gitClient: tauriGitClient,
        workspaceActivityClient: tauriWorkspaceActivityClient,
        onOpenWorktree: handleOpenWorktree,
        onWorktreeRemoved: handleWorktreeRemoved,
        onSend: handleSend,
        onComposerBusyChange: handleComposerBusyChange,
        onSelectModel: handleSelectModel,
        onSelectExecutionMode: handleSelectExecutionMode,
        onOpenSettings,
        onChatRuntimeControlsChange: handleChatRuntimeControlsChange,
        onPickReadableFiles: pickReadableFiles,
        onPickWorkspaceFolder: pickWorkspaceFolder,
        onPasteFiles: importReadableFiles,
        onLoadUploadedImagePreview: loadComposerUploadedImagePreview,
        loadHistoryPrompts: loadComposerHistoryPrompts,
        // 提示词澄清：当前会话模型跑纯文本补全；clarifyContext 只喂轻量工作区
        // 信息（分支无现成状态，留空不为此新拉 git）。总开关关闭时不传执行器，
        // ChatComposerBar 随之隐藏澄清按钮。
        runClarifyTurn: settings.customSettings.promptClarifyEnabled
          ? getConversationClarifyRunner(currentConversationId)
          : undefined,
        clarifyContext: { workdir: displayedConversationWorkdir },
        onRemovePendingUpload: removePendingUpload,
        onReplacePendingUpload: replacePendingUpload,
        onRunQueuedTurnNow: runQueuedTurnNow,
        onMoveQueuedTurnUp: moveQueuedTurnUp,
        onEditQueuedTurn: editQueuedTurn,
        onRemoveQueuedTurn: removeQueuedTurn,
        commandHost: composerCommandHost,
      },
    }),
    [
      composerCommandHost,
      conversationReferencesSupported,
      currentConversationWorkspaceRoot,
      currentModelContextWindow,
      currentModelLabel,
      currentPaneRunning,
      displayedConversationWorkdir,
      editQueuedTurn,
      enabledComposerSkills,
      fileDropDescription,
      fileDropLimitHint,
      fileDropTitle,
      getConversationClarifyRunner,
      handleBranchConversation,
      handleChatRuntimeControlsChange,
      handleChatTranscriptWidthChange,
      handleComposerBusyChange,
      handleEmptyStateSuggestion,
      handleLoadEarlierHistory,
      handleOpenChatFileLink,
      handleOpenWorktree,
      handleResendFromEdit,
      handleSelectExecutionMode,
      handleSelectModel,
      handleSend,
      handleSttError,
      handleWorktreeRemoved,
      hasModels,
      importReadableFiles,
      isAgentDevExecutionMode,
      isComposerInputDisabled,
      isConversationHydrating,
      isConversationHydrationFailed,
      isFileDropActive,
      isSending,
      isUploadingFiles,
      liveTranscriptStore,
      loadComposerHistoryPrompts,
      locale,
      mentionApps,
      mentionableConversations,
      modelOptions,
      moveQueuedTurnUp,
      onOpenSettings,
      pickReadableFiles,
      pickWorkspaceFolder,
      removePendingUpload,
      replacePendingUpload,
      removeQueuedTurn,
      renderedConversationView,
      runQueuedTurnNow,
      searchMentionableConversations,
      selectedValue,
      setSettings,
      settings.customSettings.chatTranscript.width,
      settings.customSettings.composerContextDisplay,
      settings.customSettings.promptClarifyEnabled,
      settings.stt.enabled,
      settings.stt.provider,
      settings.stt.providers,
      settings.system.commandSafetyMode,
      settings.system.executionMode,
      sttProviderOverride,
      trajectoryHost,
      currentConversationId,
      transcriptItems,
      conversationSurfaceController,
      conversationState.transcript.hasMoreBefore,
      conversationOpenState.showOverlay,
      contextUsageTokensSource,
      composerPlaceholder,
      chatRuntimeControlsForCurrentProvider,
      chatRuntimeThinkingAlwaysOn,
      changedFilesActions,
      addNotify,
      chatRuntimeReasoningOptions,
      canDropUpload,
      branchPendingMessageId,
      activeWorkspaceProject,
    ],
  );

  // ---- Session workbench (flag-gated) ----
  // The window-level pane tree. Invariant: the focused pane's conversation is
  // the page's current conversation; focusing another pane routes through the
  // existing conversation-select pipeline, so hydration, drafts and model
  // state keep their legacy semantics. Unfocused panes render from the
  // per-conversation runtime cache and live transcript stores.
  const initialWorkbenchProjectRef = useRef<ProjectRef>({
    projectId: `conversation:${initialConversationRef.current.conversationId}`,
    projectPathKey: `conversation:${initialConversationRef.current.conversationId}`,
  });
  const workbenchGeometryRef = useRef<WorkbenchGeometry | null>(null);
  const workbenchCanvasRef = useRef<HTMLDivElement | null>(null);
  const handleWorkbenchGeometryChange = useCallback((geometry: WorkbenchGeometry) => {
    workbenchGeometryRef.current = geometry;
  }, []);
  // Every rejected command that failed purely for lack of room gets one
  // toast, wherever it came from — drag drop, auto-dock menu, or keyboard.
  // Other codes (stale revision, duplicate surface) are internal races the
  // user never asked for and stay silent.
  const handleWorkbenchCommandError = useCallback(
    (error: WorkbenchCommandError) => {
      if (error.code === "insufficient-space") {
        addNotify("error", t("workbench.noSpaceForSplit"));
      }
    },
    [addNotify, t],
  );
  const workbench = useWindowWorkbench({
    initialConversationId: initialConversationRef.current.conversationId,
    initialProject: initialWorkbenchProjectRef.current,
    geometryRef: workbenchGeometryRef,
    // The canvas renders 6px dividers; the geometry library's default is 8.
    dividerSize: WORKBENCH_CANVAS_DIVIDER_SIZE,
    onCommandError: handleWorkbenchCommandError,
  });

  // A pane focus/drop selects its conversation asynchronously; until the
  // selection lands, syncCurrentConversation must not rebind the focused pane
  // back to the outgoing conversation.
  const workbenchPendingSelectRef = useRef<string | null>(null);

  // Right Dock follows the focused pane's project context when the pane maps
  // to a known, non-archived, non-missing workspace project. A stale
  // ProjectRef never falls back to a different project. Resolution lives in
  // resolveWorkbenchPaneProject so the invariant is model-testable.
  const activateWorkbenchPaneProject = useCallback(
    (projectPathKey?: string) => {
      const project = resolveWorkbenchPaneProject(projectPathKey, {
        workspaceProjects,
        archivedWorkspaceProjectPathKeys,
        missingWorkspaceProjectPathKeys,
      });
      if (project) activateWorkspaceProject(project);
    },
    [
      activateWorkspaceProject,
      archivedWorkspaceProjectPathKeys,
      missingWorkspaceProjectPathKeys,
      workspaceProjects,
    ],
  );

  const selectWorkbenchConversation = useCallback(
    (conversationId: string, projectPathKey?: string) => {
      if (conversationId !== currentConversationIdRef.current) {
        workbenchPendingSelectRef.current = conversationId;
        handleSelectConversation(conversationId);
      }
      activateWorkbenchPaneProject(projectPathKey);
    },
    [activateWorkbenchPaneProject, currentConversationIdRef, handleSelectConversation],
  );

  const handleWorkbenchFocusPane = useCallback(
    (paneId: string) => {
      const pane = workbench.focusPane(paneId);
      if (!pane) return;
      // Only conversation surfaces drive the page's current conversation;
      // terminal panes still steer the Right Dock's project context.
      if (pane.surface.kind !== "conversation") {
        activateWorkbenchPaneProject(surfaceProjectRef(pane.surface)?.projectPathKey);
        return;
      }
      selectWorkbenchConversation(pane.surface.conversationId, pane.surface.project.projectPathKey);
    },
    [activateWorkbenchPaneProject, selectWorkbenchConversation, workbench],
  );

  const focusWorkbenchConversationPane = useCallback(
    (conversationId: string) => {
      const paneId = workbench.paneIdForConversation(conversationId);
      if (paneId) handleWorkbenchFocusPane(paneId);
    },
    [handleWorkbenchFocusPane, workbench],
  );

  const handleWorkbenchClosePane = useCallback(
    (paneId: string) => {
      const pane = workbench.layoutRef.current.panes[paneId];
      const result = workbench.closePane(paneId);
      // Pane 关闭即结束这次会话视图投影。只有布局确认移除成功后才清理，
      // 避免失败的关闭操作把仍在画布上的轨迹视图强制切回会话。
      if (pane?.surface.kind === "conversation" && !workbench.layoutRef.current.panes[paneId]) {
        setConversationView(pane.surface.conversationId, "conversation");
      }
      // 终端 Pane 的关闭 = 终止终端(不再 Detach 回 Right Dock):进程由
      // terminalPaneClose 先关,这里在布局移除后回收绑定,再次拖入走全新
      // surface 身份。先关 Pane 再删绑定,同一事件批处理内宿主已卸载,不会
      // 把空绑定误判为待新建。
      if (pane?.surface.kind === "localTerminal" || pane?.surface.kind === "sshTerminal") {
        terminalPaneBindings.delete(pane.surface.surfaceId);
      }
      // 项目工具 Pane 的关闭同时关闭 dock 里的该工具:租约释放后 dock 不再把
      // tab 弹回来。只在布局确认移除后写设置,失败的关闭不动 dock 状态。
      if (
        pane &&
        isProjectToolSurface(pane.surface) &&
        !workbench.layoutRef.current.panes[paneId]
      ) {
        const { kind, project } = pane.surface;
        setSettings((prev) => releaseProjectToolFromDock(prev, kind, project.projectPathKey));
      }
      if (result.closedFocused && result.nextConversationId) {
        const nextPaneId = workbench.paneIdForConversation(result.nextConversationId);
        const nextPane = nextPaneId ? workbench.layoutRef.current.panes[nextPaneId] : null;
        selectWorkbenchConversation(
          result.nextConversationId,
          nextPane ? surfaceProjectRef(nextPane.surface)?.projectPathKey : undefined,
        );
      }
    },
    [selectWorkbenchConversation, setConversationView, setSettings, workbench],
  );

  // Pane 的 × / Meta+Alt+W:终端 Pane 先终止终端(运行中的会话在 Pane 内红条
  // 确认),由 closed 事件联动收 Pane;其它 Pane 直接关闭。
  const terminalPaneClose = useTerminalPaneCloseFlow({
    client: tauriTerminalClient,
    sessions: terminalSessions,
    bindings: terminalPaneBindings,
    layout: workbench.layout,
    closePane: handleWorkbenchClosePane,
    onError: (message) => addNotify("error", message),
  });
  const requestWorkbenchClosePane = terminalPaneClose.requestClosePane;

  const workbenchProjectForConversation = useCallback(
    (item: SidebarConversation): ProjectRef => {
      const cwd = item.cwd?.trim() || "";
      const project = cwd
        ? workspaceProjects.find(
            (entry) => workspaceProjectPathKey(entry.path) === workspaceProjectPathKey(cwd),
          )
        : undefined;
      return {
        projectId: project?.id ?? `conversation:${item.id}`,
        projectPathKey: cwd ? workspaceProjectPathKey(cwd) : `conversation:${item.id}`,
      };
    },
    [workspaceProjects],
  );

  // Workspace drops await the exact draft id returned by the legacy creation
  // path. The sync effect only pauses for that identified draft, so it cannot
  // consume the target on an unrelated current-conversation update.
  const workspaceDropSequenceRef = useRef(0);
  const pendingWorkspaceDropRef = useRef<PendingWorkspaceDropOperation | null>(null);

  // biome-ignore lint/correctness/useExhaustiveDependencies: The mutable runtime cache ref intentionally supplies the latest draft workdir without changing the drag handler identity.
  const handleWorkbenchDropCommit = useCallback(
    (commit: WorkbenchDropCommit) => {
      // Stale layout revision (focus/structure changed mid-drag): cancel the
      // transaction instead of replaying stale geometry.
      if (commit.revision !== workbench.layoutRef.current.revision) {
        addNotify("error", t("workbench.dropStateChanged"));
        return;
      }
      const { payload, target } = commit;
      if (payload.kind === "workspace") {
        if (target.kind === "pane-center") return;
        const pathKey = workspaceProjectPathKey(payload.projectPath);
        if (archivedWorkspaceProjectPathKeys.has(pathKey)) return;
        const project = workspaceProjects.find(
          (entry) => workspaceProjectPathKey(entry.path) === pathKey,
        );
        if (!project) return;
        const operationId = workspaceDropSequenceRef.current + 1;
        workspaceDropSequenceRef.current = operationId;
        pendingWorkspaceDropRef.current = {
          operationId,
          projectPathKey: pathKey,
          conversationId: null,
        };
        void commitWorkspaceDropConversation({
          revision: commit.revision,
          target,
          project: { projectId: project.id, projectPathKey: pathKey },
          startConversation: () => handleNewConversationForProject(project),
          onConversationCreated: (conversationId) => {
            const pending = pendingWorkspaceDropRef.current;
            if (pending?.operationId === operationId) {
              pendingWorkspaceDropRef.current = { ...pending, conversationId };
            }
          },
          currentRevision: () => workbench.layoutRef.current.revision,
          conversationMatchesProject: (conversationId) => {
            const draftWorkdir =
              conversationRuntimeCacheRef.current.get(conversationId)?.workdir?.trim() || "";
            return Boolean(draftWorkdir) && workspaceProjectPathKey(draftWorkdir) === pathKey;
          },
          paneIdForConversation: workbench.paneIdForConversation,
          openConversation: workbench.openConversation,
        })
          .then((result) => {
            if (pendingWorkspaceDropRef.current?.operationId === operationId) {
              pendingWorkspaceDropRef.current = null;
            }
            if (result.kind === "opened") return;
            if (result.kind === "already-open") {
              const paneId = workbench.paneIdForConversation(result.conversationId);
              if (paneId) handleWorkbenchFocusPane(paneId);
              return;
            }
            // not-created/stale/identity-mismatch/rejected:暂停窗口内被 defer
            // 掉的会话切换必须补一次同步,且项目身份取当前会话自己的解析——
            // identity-mismatch 的定义就是草稿 workdir 不属于拖入项目,绝不能
            // 拿拖入项目的 ProjectRef 强绑聚焦 Pane(checkpoint 授权根、文件
            // 投放作用域都会跟着错位)。
            workbench.syncCurrentConversation(
              currentConversationIdRef.current,
              conversationSurfaceProject,
            );
            if (result.kind === "stale" || result.kind === "identity-mismatch") {
              addNotify("error", t("workbench.dropStateChanged"));
            }
          })
          .catch((error) => {
            if (pendingWorkspaceDropRef.current?.operationId === operationId) {
              pendingWorkspaceDropRef.current = null;
            }
            workbench.syncCurrentConversation(
              currentConversationIdRef.current,
              conversationSurfaceProject,
            );
            addNotify("error", asErrorMessage(error, t("workbench.workspaceDropFailed")));
          });
        return;
      }
      if (payload.kind === "conversation") {
        const existingPaneId = workbench.paneIdForConversation(payload.conversationId);
        if (target.kind === "pane-center") {
          // Normalized by the drag session: pane-center only survives for the
          // conversation's own pane, meaning "focus me".
          if (existingPaneId && target.paneId === existingPaneId) {
            handleWorkbenchFocusPane(existingPaneId);
            addNotify("success", t("workbench.conversationAlreadyOpen"));
          }
          return;
        }
        if (existingPaneId) {
          if (target.kind === "canvas-empty") return;
          if (workbench.movePane(existingPaneId, target)) {
            selectWorkbenchConversation(payload.conversationId, payload.project.projectPathKey);
          }
          return;
        }
        const opened = workbench.openConversation(
          { conversationId: payload.conversationId, project: payload.project },
          target,
        );
        if (opened) {
          selectWorkbenchConversation(payload.conversationId, payload.project.projectPathKey);
        }
        return;
      }
      if (payload.kind === "terminalSession" || payload.kind === "newTerminal") {
        commitTerminalDrop(payload, target, {
          layout: workbench.layoutRef.current,
          sessions: terminalSessionsRef.current,
          lease: terminalPaneLease,
          bindings: terminalPaneBindings,
          resolveProjectPath: (project) =>
            workspaceProjects.find((entry) => entry.id === project.projectId)?.path ??
            workspaceProjects.find(
              (entry) => workspaceProjectPathKey(entry.path) === project.projectPathKey,
            )?.path ??
            null,
          createSurfaceId: createTerminalSurfaceId,
          authorizeAutoLaunch: terminalPaneAutoLaunch.authorize,
          openTerminalSurface: workbench.openTerminalSurface,
          movePane: workbench.movePane,
          focusPane: handleWorkbenchFocusPane,
        });
        return;
      }
      if (payload.kind === "projectTool") {
        commitProjectToolDrop(payload, target, {
          layout: workbench.layoutRef.current,
          openProjectToolSurface: workbench.openProjectToolSurface,
          movePane: workbench.movePane,
          focusPane: handleWorkbenchFocusPane,
        });
        return;
      }
      // Moving an existing pane by its chrome drag handle.
      if (target.kind === "canvas-empty") return;
      if (target.kind === "pane-center" && target.paneId === payload.paneId) return;
      if (workbench.movePane(payload.paneId, target)) {
        const pane = workbench.layoutRef.current.panes[payload.paneId];
        // Only conversation panes drive the page's current conversation.
        if (pane?.surface.kind === "conversation") {
          selectWorkbenchConversation(
            pane.surface.conversationId,
            pane.surface.project.projectPathKey,
          );
        }
      }
    },
    [
      archivedWorkspaceProjectPathKeys,
      addNotify,
      conversationSurfaceProject,
      handleNewConversationForProject,
      handleWorkbenchFocusPane,
      selectWorkbenchConversation,
      t,
      workbench,
      workspaceProjects,
    ],
  );

  const {
    dragState: workbenchDragState,
    beginDrag: beginWorkbenchDrag,
    dragGhostRef: workbenchDragGhostRef,
  } = useWorkbenchDragSession({
    enabled: sessionWorkbench.enabled,
    canvasRef: workbenchCanvasRef,
    layoutRef: workbench.layoutRef,
    geometryRef: workbenchGeometryRef,
    onCommit: handleWorkbenchDropCommit,
    onUnavailable: (reason: WorkbenchDragUnavailableReason) => {
      addNotify(
        "error",
        t(
          reason === "geometry-unavailable"
            ? "workbench.dropStateChanged"
            : "workbench.noSpaceForSplit",
        ),
      );
    },
  });

  const handleConversationWorkbenchDragIntent = useCallback(
    (
      item: SidebarConversation,
      event: {
        pointerId: number;
        clientX: number;
        clientY: number;
        currentTarget?: EventTarget | null;
      },
    ) => {
      beginWorkbenchDrag(
        {
          kind: "conversation",
          conversationId: item.id,
          project: workbenchProjectForConversation(item),
          title: item.title,
          cwd: item.cwd,
          updatedAt: item.updatedAt,
        },
        event,
      );
    },
    [beginWorkbenchDrag, workbenchProjectForConversation],
  );

  // Right Dock 终端 tab 拖出:既有会话进入画板。dock 的 tab 只列本地会话;
  // SSH 会话从 workspace overlay 的 shell tab 拖出(handleSshTerminalTabDragIntent)。
  const handleTerminalTabWorkbenchDragIntent = useCallback(
    (
      session: TerminalSession,
      event: {
        pointerId: number;
        clientX: number;
        clientY: number;
        currentTarget?: EventTarget | null;
      },
    ) => {
      const projectPathKey = session.projectPathKey || workspaceProjectPathKey(session.cwd);
      const project = workspaceProjects.find(
        (entry) => workspaceProjectPathKey(entry.path) === projectPathKey,
      );
      beginWorkbenchDrag(
        {
          kind: "terminalSession",
          sessionId: session.id,
          project: {
            projectId: project?.id ?? `terminal:${session.id}`,
            projectPathKey,
          },
          title: session.title || session.shell || "Terminal",
        },
        event,
      );
    },
    [beginWorkbenchDrag, workspaceProjects],
  );

  // SSH overlay 的 shell tab 拖出与 dock tab 同一 payload 通路;drop 时由
  // terminalSurfaceForSession 依 session.ssh.hostId 构造 sshTerminal surface,
  // 租约建立后 overlay 自动显示"已在画板中打开"占位。
  const handleSshTerminalTabDragIntent = handleTerminalTabWorkbenchDragIntent;

  // 空态"新建终端"按钮拖出:落点新建终端 Pane(几何先行,PTY 由宿主异步建)。
  const handleNewTerminalWorkbenchDragIntent = useCallback(
    (event: {
      pointerId: number;
      clientX: number;
      clientY: number;
      currentTarget?: EventTarget | null;
    }) => {
      if (!terminalProjectPath) return;
      const project = workspaceProjects.find(
        (entry) => workspaceProjectPathKey(entry.path) === terminalProjectPathKey,
      );
      beginWorkbenchDrag(
        {
          kind: "newTerminal",
          project: {
            projectId: project?.id ?? `project:${terminalProjectPathKey}`,
            projectPathKey: terminalProjectPathKey,
          },
          title: t("projectTools.newTerminal"),
        },
        event,
      );
    },
    [beginWorkbenchDrag, t, terminalProjectPath, terminalProjectPathKey, workspaceProjects],
  );

  // Right Dock 的当前项目:项目工具(文件树/审查/内网穿透/SSH/后台任务)
  // 拖出或"在分屏中打开"时,Pane 绑定的就是这个 ProjectRef。
  const dockToolProjectRef = useCallback((): ProjectRef | null => {
    if (!terminalProjectPathKey) return null;
    const project = workspaceProjects.find(
      (entry) => workspaceProjectPathKey(entry.path) === terminalProjectPathKey,
    );
    return {
      projectId: project?.id ?? `project:${terminalProjectPathKey}`,
      projectPathKey: terminalProjectPathKey,
    };
  }, [terminalProjectPathKey, workspaceProjects]);

  const handleToolWorkbenchDragIntent = useCallback(
    (
      tool: ProjectToolSurfaceKind,
      event: {
        pointerId: number;
        clientX: number;
        clientY: number;
        currentTarget?: EventTarget | null;
      },
    ) => {
      const project = dockToolProjectRef();
      if (!project) return;
      beginWorkbenchDrag(
        {
          kind: "projectTool",
          tool,
          project,
          title: t(projectToolSurfaceTitleKey(tool)),
        },
        event,
      );
    },
    [beginWorkbenchDrag, dockToolProjectRef, t],
  );

  // 画板 Pane 持有租约的会话:overlay/占位的"前往 Pane"聚焦通路。
  const focusWorkbenchTerminalPane = useCallback(
    (sessionId: string) => {
      const paneId = terminalPaneLease.paneIdFor(sessionId);
      if (paneId && workbench.layoutRef.current.panes[paneId]) {
        handleWorkbenchFocusPane(paneId);
      }
    },
    [handleWorkbenchFocusPane, workbench],
  );

  // 会话被关闭(`closed` 事件:Pane 的 × 终止、dock 关闭或 close_project)时,
  // 持有它的 Pane 一并关闭。缺了这一环,宿主会把
  // "绑定的会话消失"当作恢复期陈旧绑定,按 launchSpec 复活一个新 PTY,
  // 表现为 dock 上的终端"关不掉"。按绑定而非租约查找,覆盖宿主取得租约
  // 前的 connecting 窗口。
  useEffect(() => {
    if (!sessionWorkbench.enabled) return;
    return tauriTerminalClient.subscribe((event) => {
      if (event.kind !== "closed") return;
      // 应用退出的 close_all 不是用户关闭单个终端:保住布局里的终端 Pane,
      // 重启后按 launchSpec 恢复。
      if (terminalAppExitGuard.isExiting()) return;
      const closedSessionId = event.sessionId?.trim() || event.session?.id || "";
      if (!closedSessionId) return;
      const paneId = findTerminalPaneForSession(closedSessionId, {
        bindings: terminalPaneBindings,
        layout: workbench.layoutRef.current,
      });
      if (paneId) handleWorkbenchClosePane(paneId);
    });
  }, [handleWorkbenchClosePane, workbench]);

  const handleProjectWorkbenchDragIntent = useCallback(
    (
      project: WorkspaceProject,
      event: {
        pointerId: number;
        clientX: number;
        clientY: number;
        currentTarget?: EventTarget | null;
      },
    ) => {
      beginWorkbenchDrag(
        {
          kind: "workspace",
          projectId: project.id,
          projectPath: project.path,
          title: project.name,
        },
        event,
      );
    },
    [beginWorkbenchDrag],
  );

  // Menu alternative to dragging: dock beside the focused pane. Deterministic
  // auto-dock with the same hard minimum-size checks as drops: right first
  // (bottom first on narrow canvases), then the other axis, explicit rejection
  // when no legal space remains.
  const resolveWorkbenchAutoDockTarget = useCallback(() => {
    const layout = workbench.layoutRef.current;
    if (!layout.focusedPaneId) return { kind: "canvas-empty" } as const;
    const geometry = workbenchGeometryRef.current;
    const focusedRect = geometry?.panes.find((pane) => pane.paneId === layout.focusedPaneId)?.rect;
    if (!geometry || !focusedRect) return null;
    const preferVertical = geometry.canvas.width < 680;
    const edges = preferVertical ? (["bottom", "right"] as const) : (["right", "bottom"] as const);
    for (const edge of edges) {
      if (canSplitRectAtEdge(focusedRect, edge)) {
        return {
          kind: "pane-edge",
          paneId: layout.focusedPaneId,
          edge,
        } as const;
      }
    }
    return null;
  }, [workbench]);

  const handleOpenConversationInSplit = useCallback(
    (item: SidebarConversation) => {
      const existingPaneId = workbench.paneIdForConversation(item.id);
      if (existingPaneId) {
        handleWorkbenchFocusPane(existingPaneId);
        return;
      }
      const target = resolveWorkbenchAutoDockTarget();
      if (!target) {
        addNotify("error", t("workbench.noSpaceForSplit"));
        return;
      }
      const project = workbenchProjectForConversation(item);
      const opened = workbench.openConversation({ conversationId: item.id, project }, target);
      if (opened) {
        selectWorkbenchConversation(item.id, project.projectPathKey);
      }
    },
    [
      addNotify,
      handleWorkbenchFocusPane,
      resolveWorkbenchAutoDockTarget,
      selectWorkbenchConversation,
      t,
      workbench,
      workbenchProjectForConversation,
    ],
  );

  // 同一提交通路的键盘/菜单入口:终端 tab 无需拖拽也能进工作台。已租用的会话
  // 由 commitTerminalDrop 自己走"移动既有 Pane",不会二次开 Pane。
  const handleOpenTerminalInWorkbenchSplit = useCallback(
    (session: TerminalSession) => {
      const target = resolveWorkbenchAutoDockTarget();
      if (!target) {
        addNotify("error", t("workbench.noSpaceForSplit"));
        return;
      }
      const projectPathKey = session.projectPathKey || workspaceProjectPathKey(session.cwd);
      const project = workspaceProjects.find(
        (entry) => workspaceProjectPathKey(entry.path) === projectPathKey,
      );
      commitTerminalDrop(
        {
          kind: "terminalSession",
          sessionId: session.id,
          project: {
            projectId: project?.id ?? `terminal:${session.id}`,
            projectPathKey,
          },
          title: session.title || session.shell || "Terminal",
        },
        target,
        {
          layout: workbench.layoutRef.current,
          sessions: terminalSessionsRef.current,
          lease: terminalPaneLease,
          bindings: terminalPaneBindings,
          resolveProjectPath: (ref) =>
            workspaceProjects.find((entry) => entry.id === ref.projectId)?.path ??
            workspaceProjects.find(
              (entry) => workspaceProjectPathKey(entry.path) === ref.projectPathKey,
            )?.path ??
            null,
          createSurfaceId: createTerminalSurfaceId,
          authorizeAutoLaunch: terminalPaneAutoLaunch.authorize,
          openTerminalSurface: workbench.openTerminalSurface,
          movePane: workbench.movePane,
          focusPane: handleWorkbenchFocusPane,
        },
      );
    },
    [
      addNotify,
      handleWorkbenchFocusPane,
      resolveWorkbenchAutoDockTarget,
      t,
      workbench,
      workspaceProjects,
    ],
  );

  const handleOpenToolInWorkbenchSplit = useCallback(
    (tool: ProjectToolSurfaceKind) => {
      const project = dockToolProjectRef();
      if (!project) return;
      openProjectToolInSplit(tool, project, {
        layout: workbench.layoutRef.current,
        openProjectToolSurface: workbench.openProjectToolSurface,
        focusPane: handleWorkbenchFocusPane,
        resolveAutoDockTarget: resolveWorkbenchAutoDockTarget,
        onNoSpace: () => addNotify("error", t("workbench.noSpaceForSplit")),
      });
    },
    [
      addNotify,
      dockToolProjectRef,
      handleWorkbenchFocusPane,
      resolveWorkbenchAutoDockTarget,
      t,
      workbench,
    ],
  );

  const handleOpenNewTerminalInWorkbenchSplit = useCallback(() => {
    const target = resolveWorkbenchAutoDockTarget();
    if (!target) {
      addNotify("error", t("workbench.noSpaceForSplit"));
      return;
    }
    if (!terminalProjectPath) return;
    const project = workspaceProjects.find(
      (entry) => workspaceProjectPathKey(entry.path) === terminalProjectPathKey,
    );
    commitTerminalDrop(
      {
        kind: "newTerminal",
        project: {
          projectId: project?.id ?? `project:${terminalProjectPathKey}`,
          projectPathKey: terminalProjectPathKey,
        },
        title: t("projectTools.newTerminal"),
      },
      target,
      {
        layout: workbench.layoutRef.current,
        sessions: terminalSessionsRef.current,
        lease: terminalPaneLease,
        bindings: terminalPaneBindings,
        resolveProjectPath: (ref) =>
          workspaceProjects.find((entry) => entry.id === ref.projectId)?.path ??
          workspaceProjects.find(
            (entry) => workspaceProjectPathKey(entry.path) === ref.projectPathKey,
          )?.path ??
          null,
        createSurfaceId: createTerminalSurfaceId,
        authorizeAutoLaunch: terminalPaneAutoLaunch.authorize,
        openTerminalSurface: workbench.openTerminalSurface,
        movePane: workbench.movePane,
        focusPane: handleWorkbenchFocusPane,
      },
    );
  }, [
    addNotify,
    handleWorkbenchFocusPane,
    resolveWorkbenchAutoDockTarget,
    t,
    terminalProjectPath,
    terminalProjectPathKey,
    workbench,
    workspaceProjects,
  ]);

  // Native file drag hover: focus the conversation pane under the cursor for
  // visual and keyboard continuity. Final attachment ownership is carried by
  // the composer's data-file-upload-conversation-id marker at drop time.
  const lastNativeDropHoverPaneRef = useRef<string | null>(null);
  workbenchNativeDropHoverRef.current = (point) => {
    if (!sessionWorkbench.enabled || !point) {
      lastNativeDropHoverPaneRef.current = null;
      return;
    }
    const geometry = workbenchGeometryRef.current;
    const canvasElement = workbenchCanvasRef.current;
    if (!geometry || !canvasElement) return;
    const canvasRect = canvasElement.getBoundingClientRect();
    const target = hitTestWorkbenchDrop(
      geometry,
      point.x - canvasRect.left,
      point.y - canvasRect.top,
    );
    const paneId =
      target && (target.kind === "pane-center" || target.kind === "pane-edge")
        ? target.paneId
        : null;
    if (!paneId || paneId === lastNativeDropHoverPaneRef.current) return;
    lastNativeDropHoverPaneRef.current = paneId;
    if (workbench.layoutRef.current.focusedPaneId !== paneId) {
      handleWorkbenchFocusPane(paneId);
    }
  };

  // Keep the focused pane bound to the page's current conversation (the
  // legacy "conversation swaps beneath the stable pane" behaviour), unless a
  // pane-initiated selection is still in flight.
  const lastWorkbenchSyncedConversationRef = useRef<string | null>(null);
  useEffect(() => {
    if (!sessionWorkbench.enabled) return;
    const pending = workbenchPendingSelectRef.current;
    if (
      pending &&
      pending !== currentConversationId &&
      lastWorkbenchSyncedConversationRef.current === currentConversationId
    ) {
      return;
    }
    workbenchPendingSelectRef.current = null;
    // Workspace drop: keep normal sync paused for the whole operation, not
    // merely its first render. Once startConversation resolves, the exact
    // draft id replaces the temporary project-key match.
    const pendingWorkspaceDrop = pendingWorkspaceDropRef.current;
    const draftWorkdir =
      conversationRuntimeCacheRef.current.get(currentConversationId)?.workdir?.trim() || "";
    if (
      shouldDeferWorkspaceDropConversationSync(
        pendingWorkspaceDrop,
        currentConversationId,
        workspaceProjectPathKey(draftWorkdir),
      )
    ) {
      return;
    }
    lastWorkbenchSyncedConversationRef.current = currentConversationId;
    workbench.syncCurrentConversation(currentConversationId, conversationSurfaceProject);
  }, [currentConversationId, conversationSurfaceProject, conversationRuntimeCacheRef, workbench]);

  // Close panes whose conversation was deleted from history (the focused
  // pane already falls back through the legacy new-conversation path).
  useEffect(() => {
    if (!sessionWorkbench.enabled) return;
    const layout = workbench.layoutRef.current;
    for (const pane of Object.values(layout.panes)) {
      if (pane.surface.kind !== "conversation") continue;
      const conversationId = pane.surface.conversationId;
      if (conversationId === currentConversationId) continue;
      const item = sidebarConversationsById.get(conversationId);
      if (!item && conversationPersistenceCursorRef.current.has(conversationId)) {
        handleWorkbenchClosePane(pane.paneId);
      }
    }
  }, [
    conversationPersistenceCursorRef,
    currentConversationId,
    handleWorkbenchClosePane,
    sidebarConversationsById,
    workbench,
  ]);

  // Keyboard equivalents for workbench pane commands, all on Meta/Ctrl+Alt:
  // Arrow focuses the adjacent pane, Shift+Arrow moves the focused pane there,
  // and =/+ equalizes its parent split. Every command needs at least two panes;
  // with one pane the workbench has nothing to navigate. Closing the focused
  // pane is the rebindable "close current view" shortcut command.
  useEffect(() => {
    if (!sessionWorkbench.enabled) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || !event.altKey || !(event.metaKey || event.ctrlKey)) return;
      const layout = workbench.layoutRef.current;
      const focusedPaneId = layout.focusedPaneId;
      if (!focusedPaneId || Object.keys(layout.panes).length < 2) return;

      const direction =
        event.key === "ArrowLeft"
          ? ("left" as const)
          : event.key === "ArrowRight"
            ? ("right" as const)
            : event.key === "ArrowUp"
              ? ("top" as const)
              : event.key === "ArrowDown"
                ? ("bottom" as const)
                : null;
      if (direction) {
        const geometry = workbenchGeometryRef.current;
        if (!geometry) return;
        const nextPaneId = findAdjacentPaneId(geometry, focusedPaneId, direction);
        if (!nextPaneId) return;
        event.preventDefault();
        // Shift grafts the focused pane onto the neighbour's far edge, so the
        // pane ends up exactly where a plain focus move would have gone.
        if (event.shiftKey) {
          workbench.movePane(focusedPaneId, {
            kind: "pane-edge",
            paneId: nextPaneId,
            edge: direction,
          });
          return;
        }
        handleWorkbenchFocusPane(nextPaneId);
        return;
      }

      if (event.shiftKey) return;
      if (event.key === "=" || event.key === "+") {
        const splitId = findParentSplitId(layout, focusedPaneId);
        if (!splitId) return;
        event.preventDefault();
        workbench.equalizeSplit(splitId);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [handleWorkbenchFocusPane, workbench]);

  // Background pane controllers (conversations visible in unfocused panes).
  const backgroundControllersRef = useRef(new Map<string, ConversationSurfaceController>());
  const getBackgroundConversationController = useCallback(
    (conversationId: string, project: ProjectRef): ConversationSurfaceController => {
      const existing = backgroundControllersRef.current.get(conversationId);
      if (existing) return existing;
      const controller = createConversationSurfaceController({
        conversationId,
        project,
        registry: conversationRuntimeRegistry,
        actions: conversationControllerActions,
      });
      backgroundControllersRef.current.set(conversationId, controller);
      return controller;
    },
    [conversationControllerActions, conversationRuntimeRegistry],
  );
  type BackgroundComposerCommandEntry = {
    host: ComposerCommandHost;
    latest: {
      modelLabel: string;
      contextWindow: number | undefined;
      contextUsageTokensSource: ReturnType<typeof createContextUsageTokensSource>;
      workdir: string | undefined;
      selectModel: (selection: SelectedModel) => void;
      /** 背景 Pane 的“/”指令发送，按该 Pane 的会话路由。 */
      sendTurn: (
        text: string,
        command?: ComposerTurnCommand,
        options?: { runtimeControls?: ChatRuntimeControls; draft?: MentionComposerDraft },
      ) => unknown;
    };
  };
  const backgroundComposerCommandHostsRef = useRef(
    new Map<string, BackgroundComposerCommandEntry>(),
  );
  useEffect(() => {
    if (!sessionWorkbench.enabled) return;
    const keep = new Set(
      Object.values(workbench.layout.panes).flatMap((pane) =>
        pane.surface.kind === "conversation" ? [pane.surface.conversationId] : [],
      ),
    );
    for (const [conversationId, controller] of backgroundControllersRef.current) {
      if (!keep.has(conversationId)) {
        controller.dispose();
        backgroundControllersRef.current.delete(conversationId);
      }
    }
    for (const conversationId of backgroundComposerCommandHostsRef.current.keys()) {
      if (!keep.has(conversationId))
        backgroundComposerCommandHostsRef.current.delete(conversationId);
    }
  }, [workbench.layout]);
  // 布局对账:终端 drop 事务在宿主挂载前同步占约,Pane 若在宿主接手
  // release 前被关闭,租约会永久悬挂(dock 里永远隐藏该终端)。宿主持有
  // 的租约在其卸载 cleanup 中先于本 effect 释放,不受影响。
  useEffect(() => {
    releaseOrphanTerminalPaneLeases(terminalPaneLease, workbench.layout);
  }, [workbench.layout]);
  useEffect(
    () => () => {
      for (const controller of backgroundControllersRef.current.values()) {
        controller.dispose();
      }
      backgroundControllersRef.current.clear();
    },
    [],
  );

  // Read-and-interact binding for panes not hosting the current conversation.
  // Attach/send/stop/chip-remove route by this pane's conversationId. Other
  // interactions that still go through page-level current-conversation
  // machinery focus the pane first.
  // 背景 Pane 的 binding 每次渲染重建；“/”指令宿主按会话缓存，保持引用稳定，
  // 随渲染变化的读数放进 latest，由宿主的 getter 读取。
  const resolveBackgroundComposerCommandHost = (
    conversationId: string,
    latest: BackgroundComposerCommandEntry["latest"],
  ): ComposerCommandHost => {
    const cache = backgroundComposerCommandHostsRef.current;
    const cached = cache.get(conversationId);
    if (cached) {
      cached.latest = latest;
      return cached.host;
    }
    const entry: BackgroundComposerCommandEntry = {
      latest,
      host: createGuiComposerCommandHost({
        t,
        client: kBrainClient,
        getKBrainSessionId: () => getKBrainSessionId(conversationId),
        onGoalState: (state) => publishGoalState(conversationId, state),
        reloadConversation: () => reloadConversationLatestRef.current(conversationId),
        getWorkdir: () => entry.latest.workdir,
        getRuntimeControls: () => composerCommandLatestRef.current.runtimeControls,
        isDraftReserved: () => composerCommandLatestRef.current.isDraftReserved(conversationId),
        sendTurn: (text, command, options) => entry.latest.sendTurn(text, command, options),
        compact: () => manualCompactActionRef.current({ conversationId }),
        getModelOptions: () => composerCommandLatestRef.current.modelOptions,
        selectModel: (selection) => entry.latest.selectModel(selection),
      }),
    };
    cache.set(conversationId, entry);
    return entry.host;
  };

  const buildBackgroundPaneBinding = (
    surface: ConversationWorkbenchSurface,
  ): ConversationPaneBinding => {
    const conversationId = surface.conversationId;
    const controller = getBackgroundConversationController(conversationId, surface.project);
    const runtimeEntry = conversationRuntimeRegistry.getSnapshot(conversationId);
    const historyItem = sidebarConversationsById.get(conversationId);
    const workspaceRoot = historyItem?.cwd?.trim() || runtimeEntry?.workdir?.trim() || undefined;
    const paneSelectedModel = resolveActiveModelSelection(
      settings,
      runtimeEntry?.selectedModel ?? undefined,
    );
    const paneSelectedValue = paneSelectedModel
      ? toModelValue(paneSelectedModel.customProviderId, paneSelectedModel.model)
      : undefined;
    const paneProvider = paneSelectedModel
      ? settings.customProviders.find((entry) => entry.id === paneSelectedModel.customProviderId)
      : undefined;
    const paneRuntimeControls = normalizeChatRuntimeControlsForProvider(
      applyConversationThinking(settings.chatRuntimeControls, paneSelectedModel),
      {
        providerId: paneProvider?.type,
        requestFormat: paneProvider?.requestFormat,
        modelId: paneSelectedModel?.model,
        nativeWebSearchSupported: paneProvider?.nativeWebSearchSupported,
      },
    );
    const paneReasoningOptions = getChatRuntimeReasoningLevelsForProvider({
      providerId: paneProvider?.type,
      requestFormat: paneProvider?.requestFormat,
      modelId: paneSelectedModel?.model,
    });
    const paneThinkingAlwaysOn = isThinkingAlwaysOnForModel(
      paneProvider?.type ?? "claude_code",
      paneSelectedModel?.model,
    );
    const paneModelLabel = (() => {
      if (!paneSelectedModel) return t("chat.selectModel");
      const option = modelOptions.find((entry) => entry.value === paneSelectedValue);
      return option ? `${option.providerName} / ${option.model}` : paneSelectedModel.model;
    })();
    const paneContextWindow = (() => {
      if (!paneSelectedModel) return undefined;
      const provider = settings.customProviders.find(
        (entry) => entry.id === paneSelectedModel.customProviderId,
      );
      if (!provider) return undefined;
      return findProviderModelConfig(provider, paneSelectedModel.model).contextWindow;
    })();
    const paneIsRunning = isConversationRunning(conversationId) || runtimeEntry?.isSending === true;
    const paneContextUsageTokensSource = createContextUsageTokensSource({
      isRunning: paneIsRunning || runtimeEntry?.compactionStatus?.phase === "running",
      conversationId,
      transcriptItems: runtimeEntry?.state.transcript.items ?? [],
      liveTranscriptStore: getConversationLiveTranscriptStore(conversationId),
      getCompactionController,
    });
    const paneTrajectoryActive = viewForConversation(conversationId) === "trajectory";
    const focusGuard = <Args extends unknown[]>(fn: (...args: Args) => void) => {
      return (...args: Args) => {
        if (currentConversationIdRef.current !== conversationId) {
          focusWorkbenchConversationPane(conversationId);
          return;
        }
        fn(...args);
      };
    };
    // Send routes by this pane's conversationId (mirroring Stop), never by the
    // page's focused conversation: a busy conversation enqueues the turn, an
    // idle one sends immediately. Uploads come from the pane conversation's
    // own store — the focused pane's pending files must never ride along.
    const paneSendDraft = async (draft: MentionComposerDraft) => {
      const uploads = conversationRuntimeRegistry.uploads.getSnapshot(conversationId).slice();
      const runtime = conversationRuntimeRegistry.getSnapshot(conversationId);
      if (isConversationRunning(conversationId) || runtime?.isSending) {
        return enqueueComposerTurnForConversation({
          conversationId,
          draft,
          uploadedFiles: uploads,
        });
      }
      const accepted = await sendActionRef.current({
        conversationIdOverride: conversationId,
        composerDraftOverride: draft,
        uploadedFilesOverride: uploads,
      });
      if (accepted) {
        conversationRuntimeRegistry.uploads.set(conversationId, []);
      }
      return accepted;
    };
    return {
      controller,
      changedFilesActions,
      // 回退是写工作区的破坏性操作,只允许从焦点 Pane 发起(聚焦后走
      // primaryPaneBinding 的完整授权链);背景 Pane 一律禁用。
      checkpointRewind: {
        project: null,
        disabled: true,
        onRewound: () => undefined,
      },
      isConversationRunning: isConversationRunning(conversationId),
      // Native file drop routes only to the focused pane's composer.
      fileDrop: {
        active: false,
        canDropUpload: false,
        title: "",
        description: "",
        limitHint: "",
      },
      trajectory: {
        active: paneTrajectoryActive,
        renderContent: (snapshot) => (
          <ConversationTrajectorySurface
            conversationId={conversationId}
            host={trajectoryHost}
            transcriptItems={snapshot.runtime?.state.transcript.items ?? []}
            liveTranscriptStore={getConversationLiveTranscriptStore(conversationId)}
            workdir={workspaceRoot}
            hasMoreMessages={snapshot.runtime?.state.transcript.hasMoreBefore ?? false}
            loadEarlierMessages={() => loadEarlierHistoryActionRef.current(conversationId)}
          />
        ),
      },
      transcript: {
        workspaceRoot,
        gitClient: tauriGitClient,
        hasModels,
        onLoadEarlierHistory: () => loadEarlierHistoryActionRef.current(conversationId),
        isHistorySwitching: false,
        showUsage: isAgentDevExecutionMode,
        usageContextWindow: paneContextWindow,
        liveTranscriptStore: getConversationLiveTranscriptStore(conversationId),
        contentWidth: settings.customSettings.chatTranscript.width,
        onContentWidthChange: handleChatTranscriptWidthChange,
        onOpenFileLink: handleOpenChatFileLink,
        onResendFromEdit: focusGuard(handleResendFromEdit),
        onBranchConversation: undefined,
        branchPendingMessageId: undefined,
        onOpenSettings,
        onSuggestionSelect: focusGuard(handleEmptyStateSuggestion),
      },
      composer: {
        surface: "desktop",
        conversationId,
        isUploadingFiles: false,
        isInputDisabled: false,
        // 麦克风在开启语音输入后显示；点击设置卡片会立即切换当前供应商。
        sttSessionKey: conversationId,
        sttProvider: settings.stt.enabled
          ? (sttProviderOverride ?? settings.stt.provider ?? "tencent_cloud")
          : null,
        sttProviderConfigured:
          settings.stt.providers[sttProviderOverride ?? settings.stt.provider ?? "tencent_cloud"]
            ?.configured,
        sttTransport: desktopSttTransport,
        onSttError: handleSttError,
        inputPlaceholder: t("chat.inputHint"),
        workdir: workspaceRoot ?? "",
        enabledSkills: enabledComposerSkills,
        mentionableConversations,
        searchMentionableConversations: (query) =>
          searchMentionConversations({
            query,
            currentConversationId: conversationId,
            currentWorkdir: workspaceRoot ?? "",
          }),
        conversationReferencesSupported,
        mentionApps,
        executionMode: settings.system.executionMode,
        hasModels,
        currentModelLabel: paneModelLabel,
        modelOptions,
        selectedValue: paneSelectedValue,
        chatRuntimeControls: paneRuntimeControls,
        commandSafetyMode: settings.system.commandSafetyMode,
        onCommandSafetyModeChange: (mode) =>
          setSettings((prev) =>
            prev.system.commandSafetyMode === mode
              ? prev
              : updateSystem(prev, { commandSafetyMode: mode }),
          ),
        reasoningOptions: paneReasoningOptions,
        thinkingAlwaysOn: paneThinkingAlwaysOn,
        contextUsageTokensSource: paneContextUsageTokensSource,
        contextWindow: paneContextWindow,
        contextDisplayMode: settings.customSettings.composerContextDisplay,
        gitClient: tauriGitClient,
        workspaceActivityClient: tauriWorkspaceActivityClient,
        onOpenWorktree: handleOpenWorktree,
        onWorktreeRemoved: handleWorktreeRemoved,
        // Overridden by ConversationPaneHost with a pane-scoped handler built
        // from sendDraft (below); only the host holds this pane's composer.
        onSend: () => undefined,
        onComposerBusyChange: () => undefined,
        onSelectModel: focusGuard(handleSelectModel),
        onSelectExecutionMode: handleSelectExecutionMode,
        onOpenSettings,
        onChatRuntimeControlsChange: focusGuard(handleChatRuntimeControlsChange),
        guardModeCycle: (apply) => focusGuard(apply)(),
        onPickReadableFiles: focusGuard(pickReadableFiles),
        onPickWorkspaceFolder: focusGuard(() => {
          void pickWorkspaceFolder(conversationId, workspaceRoot ?? "");
        }),
        // Paste must not wait for pane focus: Cmd+Alt+Arrow / Tab can leave
        // the caret in this composer while currentConversationIdRef is still
        // the focused pane. Same explicit target as native drop.
        onPasteFiles: (files) => {
          void importReadableFiles(files, {
            conversationId,
            workdir: workspaceRoot ?? "",
          });
        },
        onLoadUploadedImagePreview: loadComposerUploadedImagePreview,
        loadHistoryPrompts: loadComposerHistoryPrompts,
        // 背景 Pane 的澄清执行器同样按本 Pane 会话解析模型（见
        // getConversationClarifyRunner 的惰性 getter）；总开关与主 Pane 同源。
        runClarifyTurn: settings.customSettings.promptClarifyEnabled
          ? getConversationClarifyRunner(conversationId)
          : undefined,
        // 与主 Pane 口径一致：clarifyContext 只喂本 Pane 会话的轻量工作区
        // 信息；会话无 cwd/workdir 时不传空串，避免系统提示词带噪音。
        clarifyContext: workspaceRoot ? { workdir: workspaceRoot } : undefined,
        onRemovePendingUpload: (relativePath) => removePendingUpload(relativePath, conversationId),
        onReplacePendingUpload: (relativePath, replacement) =>
          replacePendingUpload(relativePath, replacement, {
            conversationId,
            workdir: workspaceRoot ?? "",
          }),
        onRunQueuedTurnNow: runQueuedTurnNow,
        onMoveQueuedTurnUp: moveQueuedTurnUp,
        onEditQueuedTurn: focusGuard(editQueuedTurn),
        onRemoveQueuedTurn: removeQueuedTurn,
        commandHost: resolveBackgroundComposerCommandHost(conversationId, {
          modelLabel: paneModelLabel,
          contextWindow: paneContextWindow,
          contextUsageTokensSource: paneContextUsageTokensSource,
          workdir: workspaceRoot,
          selectModel: focusGuard(handleSelectModel),
          sendTurn: async (text, command, options) => {
            const runtime = conversationRuntimeRegistry.getSnapshot(conversationId);
            if (isConversationRunning(conversationId) || runtime?.isSending) {
              throw new Error(t("chat.commands.busy"));
            }
            // 附件取本 Pane 会话自己的待上传文件，与 paneSendDraft 一致。
            const uploads = conversationRuntimeRegistry.uploads.getSnapshot(conversationId).slice();
            const accepted = await sendActionRef.current({
              conversationIdOverride: conversationId,
              ...(options?.draft
                ? { composerDraftOverride: options.draft }
                : { textOverride: text }),
              uploadedFilesOverride: uploads,
              composerCommand: command,
              ...(options?.runtimeControls
                ? { runtimeControlsOverride: options.runtimeControls }
                : {}),
            });
            if (accepted) conversationRuntimeRegistry.uploads.set(conversationId, []);
            // false（开始前被拒）由宿主转成错误，草稿放回输入框。
            return accepted;
          },
        }),
      },
      sendDraft: paneSendDraft,
    };
  };

  const workbenchRegistrations: ConversationPaneRegistration[] = sessionWorkbench.enabled
    ? Object.values(workbench.layout.panes).flatMap((pane) => {
        // Only conversation panes register a host binding; terminal and
        // unsupported panes render self-contained surfaces.
        const surface = pane.surface;
        if (surface.kind !== "conversation") return [];
        return [
          {
            identity: {
              paneId: pane.paneId,
              conversationId: surface.conversationId,
              project: surface.project,
            },
            binding:
              surface.conversationId === currentConversationId
                ? primaryPaneBinding
                : buildBackgroundPaneBinding(surface),
          },
        ];
      })
    : [
        {
          identity: {
            paneId: "root-conversation-pane",
            conversationId: currentConversationId,
            project: conversationSurfaceProject,
          },
          binding: primaryPaneBinding,
        },
      ];
  const conversationPaneHostEnvironment =
    createConversationPaneHostEnvironment(workbenchRegistrations);

  // Human-readable pane title, shared by the chrome tooltip/drag payload and
  // the pane's accessible region label.
  const workbenchPaneTitle = (surface: PaneRecord["surface"]): string => {
    switch (surface.kind) {
      case "conversation":
        return sidebarConversationsById.get(surface.conversationId)?.title?.trim() || "";
      case "fileTree":
      case "gitReview":
      case "tunnel":
      case "sshTunnel":
      case "backgroundTasks":
      case "browser":
      case "plugins":
        return t(projectToolSurfaceTitleKey(surface.kind));
      case "localTerminal":
        return surface.launchSpec.title?.trim() || surface.launchSpec.shell?.trim() || "Terminal";
      case "sshTerminal":
        return surface.launchSpec.title?.trim() || surface.launchSpec.sshHostId.trim() || "SSH";
      case "unsupported":
        return surface.originalKind;
    }
  };

  // Per-pane region label: screen readers must be able to tell panes apart, so
  // terminals never read as "Conversation pane" and conversations carry their
  // title (plus the workspace name when the pane resolves to a known project).
  const workbenchPaneRegionLabel = (pane: PaneRecord): string => {
    const surface = pane.surface;
    if (surface.kind === "unsupported") return t("workbench.paneRegionUnsupported");
    const title = workbenchPaneTitle(surface);
    if (surface.kind === "localTerminal" || surface.kind === "sshTerminal") {
      return t("workbench.paneRegionTerminal").replace("{title}", title);
    }
    if (isProjectToolSurface(surface)) {
      return t("workbench.paneRegionTool").replace("{title}", title);
    }
    if (!title) return t("workbench.paneRegion");
    const workspaceName = workspaceProjects
      .find((entry) => workspaceProjectPathKey(entry.path) === surface.project.projectPathKey)
      ?.name.trim();
    if (!workspaceName) {
      return t("workbench.paneRegionConversation").replace("{title}", title);
    }
    return t("workbench.paneRegionConversationInWorkspace")
      .replace("{title}", title)
      .replace("{workspace}", workspaceName);
  };

  // 与 PaneSurfaceLayer 的 paneCount < 2(chromeless)判定保持同一口径:
  // 只要画布上有 ≥2 个 Pane,Pane chrome 就会渲染,切换点随之下沉。
  const workbenchHasMultiplePanes =
    sessionWorkbench.enabled && Object.keys(workbench.layout.panes).length >= 2;

  const renderWorkbenchPaneChrome = (
    pane: PaneRecord,
    context: { isFocused: boolean; paneCount: number; isCompact: boolean },
  ) => {
    if (context.paneCount < 2) return null;
    const surface = pane.surface;
    const title = workbenchPaneTitle(surface);
    const paneConversationView =
      surface.kind === "conversation"
        ? viewForConversation(surface.conversationId)
        : "conversation";
    return (
      <PaneChrome
        paneId={pane.paneId}
        title={title}
        isFocused={context.isFocused}
        isCompact={context.isCompact}
        dragHandleLabel={t("workbench.dragPane")}
        closeLabel={t("workbench.closePane")}
        onClose={() => requestWorkbenchClosePane(pane.paneId)}
        trajectoryToggle={
          surface.kind === "conversation"
            ? {
                isTrajectory: paneConversationView === "trajectory",
                label:
                  paneConversationView === "trajectory"
                    ? t("workbench.showConversation")
                    : t("workbench.showTrajectory"),
                onToggle: () => {
                  if (surface.kind !== "conversation") return;
                  setConversationView(
                    surface.conversationId,
                    paneConversationView === "trajectory" ? "conversation" : "trajectory",
                  );
                },
              }
            : undefined
        }
        onDragHandlePointerDown={(event) => {
          beginWorkbenchDrag(
            {
              kind: "pane",
              paneId: pane.paneId,
              surfaceKey: surfaceIdentityKey(surface),
              title,
            },
            {
              pointerId: event.pointerId,
              clientX: event.clientX,
              clientY: event.clientY,
              currentTarget: event.currentTarget,
            },
          );
        }}
      />
    );
  };

  // Right dock "Panels" tool: plugin side-pane panels and this conversation's HTML previews.
  const sandboxedUiCapabilities = useKBrainSandboxedUiCapabilities();
  const dockPluginsClient = kbrainDockPluginsClient(sandboxedUiCapabilities);
  const dockHtmlPreviews = useKBrainDockHtmlPreviews(
    sandboxedUiCapabilities,
    currentConversationId,
  );
  const htmlPreviewsSetting = settings.customSettings.chatTranscript.htmlPreviews;
  useEffect(() => {
    setKBrainHtmlPreviewsPreferred(htmlPreviewsSetting);
  }, [htmlPreviewsSetting]);

  // 项目工具 Pane 的运行环境:与 RightDockPanel 拿到的是同一批 client/回调,
  // 只是按 Pane 自己的 ProjectRef 解析项目(见 ProjectToolPaneHost)。
  const projectToolPaneEnvironment = useMemo<ProjectToolPaneEnvironment>(
    () => ({
      theme: effectiveTheme,
      fontScale: settings.customSettings.fontScale.rightDock,
      workspaceProjects,
      activeProjectPathKey: terminalProjectPathKey,
      clients: {
        terminal: tauriTerminalClient,
        git: tauriGitClient,
        textGeneration: projectToolTextGenerationClient,
        // 浏览器宿主没有 `gateway_tunnel_*`：不注入 client，内网穿透入口直接置灰。
        tunnel: projectToolTunnelClient,
        browser: embeddedBrowserClient,
        plugins: dockPluginsClient,
        htmlPreviews: dockHtmlPreviews,
        workspaceActivity: tauriWorkspaceActivityClient,
      },
      capabilities: {
        disabledMessage: projectToolsDisabledMessage,
        terminalDisabledMessage,
        gitWriteEnabled: true,
        tunnelEnabled,
        tunnelDisabledMessage,
        tunnelPublicBaseUrl: buildGatewayPublicBaseUrl(
          settings.remote.gatewayUrl,
          settings.remote.gatewayPort,
        ),
      },
      workspaceProjectRootClient: desktopWorkspaceProjectRootClient,
      workspaceRootRevision,
      fileTree: {
        getState: (projectPathKey) =>
          getRightDockFileTreeState(settings.customSettings, projectPathKey),
        onStateChange: (projectPathKey, patch) =>
          setSettings((current) => updateRightDockFileTreeState(current, projectPathKey, patch)),
        onInsertFileMention: handleRightDockInsertFileMention,
        onOpenFile: (request) => {
          if (isWorkspacePreviewPath(request.path)) {
            openWorkspaceFilePreview(request);
          } else {
            openWorkspaceEditorFile(request);
          }
        },
        onRevealInFileTree: (projectPathKey, path) => {
          if (projectPathKey === terminalProjectPathKey) handleChangedFileReveal(path);
        },
      },
      git: {
        onInsertCodeReviewSkill: codeReviewSkill ? handleRightDockInsertCodeReviewSkill : undefined,
        onInsertCommitMention: handleRightDockInsertCommitMention,
        onInsertGitFileMention: handleRightDockInsertGitFileMention,
        onInsertComposerSegments: handleRightDockInsertComposerSegments,
        focusRequest: gitReviewFocusRequest,
        onFocusRequestHandled: handleGitReviewFocusRequestHandled,
      },
      ssh: {
        hosts: settings.ssh.hosts,
        getAssociatedHostIds: (projectPathKey) =>
          getSshProjectHostIds(settings.ssh, projectPathKey),
        onAssociatedHostIdsChange: (projectPathKey, hostIds) =>
          setSettings((prev) => updateSshProjectHostIds(prev, projectPathKey, hostIds)),
        sessions: terminalSessions,
        onSessionSnapshot: (snapshot) =>
          setTerminalSessions((current) => mergeTerminalSession(current, snapshot.session)),
        onSessionClosed: (sessionId) =>
          setTerminalSessions((current) => removeTerminalSession(current, sessionId)),
        onSessionsReconcile: (sessions) =>
          setTerminalSessions((current) => reconcileSshTerminalSessions(current, sessions)),
        onOpenSession: handleOpenSshTerminal,
      },
      openExternal: (url) => {
        void openUrl(url);
      },
    }),
    [
      codeReviewSkill,
      dockHtmlPreviews,
      dockPluginsClient,
      effectiveTheme,
      embeddedBrowserClient,
      gitReviewFocusRequest,
      handleChangedFileReveal,
      handleGitReviewFocusRequestHandled,
      handleOpenSshTerminal,
      handleRightDockInsertCodeReviewSkill,
      handleRightDockInsertCommitMention,
      handleRightDockInsertComposerSegments,
      handleRightDockInsertFileMention,
      handleRightDockInsertGitFileMention,
      openWorkspaceEditorFile,
      openWorkspaceFilePreview,
      projectToolTextGenerationClient,
      setSettings,
      setTerminalSessions,
      settings.customSettings,
      settings.remote.gatewayPort,
      settings.remote.gatewayUrl,
      settings.ssh,
      projectToolTunnelClient,
      projectToolsDisabledMessage,
      terminalDisabledMessage,
      terminalProjectPathKey,
      terminalSessions,
      tunnelDisabledMessage,
      tunnelEnabled,
      workspaceProjects,
      workspaceRootRevision,
    ],
  );

  // 被画板 Pane 租用的项目工具:dock 隐藏对应 tab/内容/入口(与终端租约同口径)。
  const leasedDockTools = useMemo(
    () =>
      leasedProjectToolKinds(workbench.layout, terminalProjectPathKey, PROJECT_TOOL_SURFACE_KINDS),
    [terminalProjectPathKey, workbench.layout],
  );

  // Local dev server links in chat open in the embedded browser: reuse a
  // blank active tab, otherwise add a tab; reveal the dock tab unless a
  // workbench pane already shows the browser.
  const inAppBrowserLinkRef = useRef<(url: string) => boolean>(() => false);
  inAppBrowserLinkRef.current = (url) => {
    const client = embeddedBrowserClient;
    if (!client || projectToolsUserDisabledMessage) return false;
    const leased = leasedDockTools.has("browser");
    if (!leased && !terminalProjectPathKey) return false;
    setActiveView("chat");
    if (!leased) {
      setRightDockOpen(true);
      setSettings((prev) => openRightDockSingletonTab(prev, terminalProjectPathKey, "browser"));
    }
    void (async () => {
      const state = await client.getState();
      const activeTab = state.tabs.find((tab) => tab.id === state.activeTabId);
      if (!state.running) {
        await client.open({ url });
      } else if (isBlankBrowserTab(activeTab)) {
        await client.navigate(url, state.activeTabId ?? undefined);
      } else {
        await client.newTab(url);
      }
    })().catch((error) => {
      addNotify("warning", error instanceof Error ? error.message : String(error));
    });
    return true;
  };
  useEffect(() => {
    if (!embeddedBrowserClient) return;
    return setInAppBrowserLinkHandler((url) => inAppBrowserLinkRef.current(url));
  }, [embeddedBrowserClient]);

  // "Open in side panel" on a preview card: reveal the dock's Panels tool unless a
  // workbench pane already shows it.
  const openPanelsDockRef = useRef<() => void>(() => {});
  openPanelsDockRef.current = () => {
    setActiveView("chat");
    if (leasedDockTools.has("plugins")) return;
    setRightDockOpen(true);
    if (terminalProjectPathKey) {
      setSettings((prev) => openRightDockSingletonTab(prev, terminalProjectPathKey, "plugins"));
    }
  };
  useEffect(() => subscribeKBrainPanelsDockRequests(() => openPanelsDockRef.current()), []);

  const chatContent = sessionWorkbench.enabled ? (
    <ConversationPaneHostEnvironmentProvider value={conversationPaneHostEnvironment}>
      <WorkbenchCanvas
        canvasRef={workbenchCanvasRef}
        layout={workbench.layout}
        labels={{
          paneRegion: (pane) => workbenchPaneRegionLabel(pane),
          separator: t("workbench.resizeDivider"),
        }}
        renderPaneContent={(pane, paneContext) => {
          const surface = pane.surface;
          if (surface.kind === "localTerminal" || surface.kind === "sshTerminal") {
            return (
              <TerminalPaneHost
                paneId={pane.paneId}
                surface={surface}
                isFocused={paneContext.isFocused}
                isCompact={paneContext.isCompact}
                theme={effectiveTheme}
                sessions={terminalSessions}
                sessionsLoaded={terminalSessionsLoaded}
                onSessionGhost={verifyTerminalSessionAlive}
                closeRequest={
                  terminalPaneClose.pendingClose?.paneId === pane.paneId
                    ? {
                        busy: terminalPaneClose.pendingClose.busy,
                        onConfirm: terminalPaneClose.confirmClose,
                        onCancel: terminalPaneClose.cancelClose,
                      }
                    : undefined
                }
              />
            );
          }
          if (isProjectToolSurface(surface)) {
            return (
              <ProjectToolPaneHost
                paneId={pane.paneId}
                surface={surface}
                environment={projectToolPaneEnvironment}
              />
            );
          }
          if (surface.kind === "unsupported") {
            return (
              <UnsupportedPaneSurface paneId={pane.paneId} originalKind={surface.originalKind} />
            );
          }
          const conversationId = surface.conversationId;
          const isCurrent = conversationId === currentConversationId;
          const panePathKey = surface.project.projectPathKey;
          // Archived/missing workspaces: the conversation stays viewable but
          // the pane is clearly marked blocked; it never rebinds elsewhere.
          const blockedMessage = archivedWorkspaceProjectPathKeys.has(panePathKey)
            ? t("workbench.projectArchived")
            : missingWorkspaceProjectPathKeys.has(panePathKey)
              ? t("workbench.projectMissing")
              : null;
          const blockedBanner = blockedMessage ? (
            <div
              data-workbench-pane-blocked=""
              className={cn(
                "flex shrink-0 items-center gap-2",
                "border-b border-warning/30 bg-warning/10 px-3 py-1.5 text-xs text-warning",
              )}
            >
              {blockedMessage}
            </div>
          ) : null;
          const host = (
            <Suspense fallback={<PaneLoadingSkeleton label={t("app.loading")} />}>
              <RestorableConversationPaneHost
                ref={
                  isCurrent
                    ? (handle) => {
                        // Callback ref assigns on attach and ignores the null
                        // detach. Swapping an object ref between two mounted
                        // hosts is order-dependent: the outgoing pane's detach
                        // can run after the incoming attach and leave
                        // composerRef permanently null, so Enter in the newly
                        // focused pane sends an empty draft.
                        if (handle) conversationPaneHostRef.current = handle;
                      }
                    : undefined
                }
                paneId={pane.paneId}
                title={sidebarConversationsById.get(conversationId)?.title}
                deferHydration={!paneContext.isFocused}
              />
            </Suspense>
          );
          if (!blockedBanner) return host;
          return (
            <div className="flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden">
              {blockedBanner}
              {host}
            </div>
          );
        }}
        renderPaneChrome={renderWorkbenchPaneChrome}
        onResizeSplit={workbench.resizeSplit}
        onEqualizeSplit={workbench.equalizeSplit}
        onFocusPane={handleWorkbenchFocusPane}
        onGeometryChange={handleWorkbenchGeometryChange}
        dropPreview={
          workbenchDragState?.previewRect
            ? {
                rect: workbenchDragState.previewRect,
                label: workbenchDragState.payload.title,
              }
            : null
        }
        emptyState={
          <WorkbenchEmptyState
            title={t("workbench.emptyTitle")}
            description={t("workbench.emptyDescription")}
          />
        }
      />
    </ConversationPaneHostEnvironmentProvider>
  ) : (
    <ConversationPaneHostEnvironmentProvider value={conversationPaneHostEnvironment}>
      <Suspense fallback={<PaneLoadingSkeleton label={t("app.loading")} />}>
        <ConversationPaneHost ref={conversationPaneHostRef} paneId="root-conversation-pane" />
      </Suspense>
    </ConversationPaneHostEnvironmentProvider>
  );

  const workbenchDragGhost =
    sessionWorkbench.enabled && workbenchDragState ? (
      <div
        ref={workbenchDragGhostRef}
        data-workbench-drag-ghost=""
        className={cn(
          "layer-popover pointer-events-none fixed max-w-220px",
          "truncate rounded-md border border-border bg-background/95 px-2.5 py-1",
          "text-xs text-foreground shadow-md",
        )}
        style={{
          left: 0,
          top: 0,
          transform: "translate3d(var(--workbench-drag-ghost-x), var(--workbench-drag-ghost-y), 0)",
          willChange: "transform",
        }}
      >
        {workbenchDragState.payload.title || t("chat.pendingTitle")}
      </div>
    ) : null;

  const webviewZoom = useWebviewZoom();
  // "Close current view" (Mod+Alt+W by default): see resolveCloseContextTarget.
  const closeActiveContextTarget = () =>
    resolveCloseContextTarget({
      activeView,
      paneCount: sessionWorkbench.enabled
        ? Object.keys(workbench.layoutRef.current.panes).length
        : 1,
      rightDockOpen: activeView === "chat" && rightDockOpen,
      focusInDock: isFocusInRightDock(),
    });
  const closeActiveContext = () => {
    const target = closeActiveContextTarget();
    if (target === "hub") {
      setActiveView("chat");
    } else if (target === "dock") {
      setRightDockOpen(false);
    } else if (target === "pane") {
      const focusedPaneId = workbench.layoutRef.current.focusedPaneId;
      if (focusedPaneId) requestWorkbenchClosePane(focusedPaneId);
    }
  };

  // Back / forward through the conversations and full-page views the main
  // area showed. Unsent drafts are not recorded: there is nothing to return to.
  const navigationHistory = useNavigationHistory({
    location: workbenchNavigationLocation({
      activeView,
      conversationId: currentConversationId,
      isDraft: isDraftConversation,
    }),
    isValid: (location) =>
      isWorkbenchNavigationLocationOpenable(location, {
        hasConversation: (id) => sidebarConversationsById.has(id),
        visibleHubs: normalizeSidebarShortcuts(settings.customSettings.sidebarShortcuts),
      }),
    navigate: (location) => {
      const target = parseNavigationLocation(location);
      if (target?.kind === "view") {
        cacheActiveComposerDraft();
        setRightDockOpen(false);
        setActiveView(target.view);
      } else if (target) {
        setActiveView("chat");
        if (target.conversationId !== currentConversationIdRef.current) {
          handleSelectConversation(target.conversationId);
        }
      }
    },
  });

  // Cmd/Ctrl+K palette: the sidebar reads this snapshot only when it opens, so
  // the closure is rebuilt per render without re-rendering the sidebar.
  const buildCommandPaletteActionsLatestRef = useRef<() => CommandPaletteAction[]>(() => []);
  buildCommandPaletteActionsLatestRef.current = () => {
    const projectToolsAvailable = !projectToolsUserDisabledMessage;
    return buildCommandPaletteActions({
      t,
      isMac: isMacLikePlatform(),
      onNewConversation: () => {
        const wasInHub = activeView !== "chat";
        setActiveView("chat");
        if (!wasInHub || !isDraftConversation) handleNewConversation();
        window.requestAnimationFrame(() => {
          window.requestAnimationFrame(() => composerRef.current?.focus());
        });
      },
      onOpenWorkspace: isAgentMode ? handleOpenCreateWorkspaceProject : undefined,
      onOpenSettings: (section) => onOpenSettings(section as Parameters<typeof onOpenSettings>[0]),
      settingsSections: [
        ...SHARED_COMMAND_PALETTE_SETTINGS_SECTIONS,
        { id: "shortcuts", labelKey: "settings.navShortcuts" },
        { id: "about", labelKey: "settings.navAbout" },
      ],
      settingsSearch: { host: desktopSettingsSearch },
      onOpenOnboarding: requestOnboarding,
      onExportDiagnostics: requestDiagnosticsExport,
      sidebar: { open: sidebarOpen, onToggle: handleToggleSidebar },
      theme: { current: settings.theme, onToggle: onToggleTheme },
      projectTools: projectToolsAvailable
        ? {
            open: activeView === "chat" && rightDockOpen,
            onToggle: () => {
              const open = activeView === "chat" && rightDockOpen;
              setActiveView("chat");
              setRightDockOpen(!open);
            },
            onOpenTool: terminalProjectPathKey
              ? (tool) => {
                  setActiveView("chat");
                  setRightDockOpen(true);
                  setSettings((prev) =>
                    openRightDockSingletonTab(prev, terminalProjectPathKey, tool),
                  );
                }
              : undefined,
          }
        : undefined,
      resourceHubs: {
        visible: normalizeSidebarShortcuts(settings.customSettings.sidebarShortcuts),
        onOpen: (resource) => {
          cacheActiveComposerDraft();
          setRightDockOpen(false);
          setActiveView(`${resource}-hub`);
        },
      },
      conversationView:
        activeView === "chat" && hasConversationReply && !workbenchHasMultiplePanes
          ? { active: renderedConversationView, onChange: setActiveConversationView }
          : undefined,
      executionMode: { isAgent: isAgentMode, onSelect: handleSelectExecutionMode },
      models: hasModels
        ? {
            options: modelOptions,
            selectedValue,
            onSelect: (value) => {
              const parsed = parseModelValue(value);
              if (parsed) handleSelectModel(parsed);
            },
          }
        : undefined,
      onStopRun: isSending ? () => stopSendingActionRef.current() : undefined,
      windowPin: isKBrainBrowserHost() ? undefined : { onToggle: toggleDesktopWindowPin },
      history: navigationHistory,
      terminal: terminalDisabledMessage
        ? undefined
        : {
            onToggle: () => {
              const toggle = resolveTerminalToggle({
                open: activeView === "chat" && rightDockOpen,
                activeTabId: rightDockProjectState.activeTabId,
                tabOrder: rightDockProjectState.tabOrder,
                sessions: projectTerminalSessions,
              });
              if (toggle.kind === "close") {
                setRightDockOpen(false);
                return;
              }
              setActiveView("chat");
              setRightDockOpen(true);
              const { sessionId } = toggle;
              if (sessionId) {
                handleRightDockProjectStateChange((current) =>
                  activateRightDockTab(current, sessionId),
                );
              }
            },
          },
      thinking: nextThinkingLevel({
        reasoningOptions: chatRuntimeReasoningOptions,
        thinkingAlwaysOn: chatRuntimeThinkingAlwaysOn,
        controls: chatRuntimeControlsForCurrentProvider,
      })
        ? {
            onCycle: () => {
              const next = nextThinkingLevel({
                reasoningOptions: chatRuntimeReasoningOptions,
                thinkingAlwaysOn: chatRuntimeThinkingAlwaysOn,
                controls: chatRuntimeControlsForCurrentProvider,
              });
              if (next) handleChatRuntimeControlsChange(next.patch);
            },
          }
        : undefined,
      zoom: !isKBrainBrowserHost()
        ? {
            level: webviewZoom.level,
            onZoomIn: webviewZoom.zoomIn,
            onZoomOut: webviewZoom.zoomOut,
            onReset: webviewZoom.reset,
          }
        : undefined,
      closeContext: closeActiveContextTarget() ? { onClose: closeActiveContext } : undefined,
    });
  };
  const getCommandPaletteActions = useCallback(
    () => buildCommandPaletteActionsLatestRef.current(),
    [],
  );
  // Palette `@` scope: files of the project the terminal / file tree use,
  // opened through the same preview / editor flow as the file tree.
  const commandPaletteFilesLatestRef = useRef<CommandPaletteFileSourceProvider>(() => null);
  commandPaletteFilesLatestRef.current = () =>
    terminalProjectPath
      ? {
          workdir: terminalProjectPath,
          open: (path) => {
            setActiveView("chat");
            handleOpenWorkspaceFile(path);
          },
        }
      : null;
  const getCommandPaletteFiles = useCallback(() => commandPaletteFilesLatestRef.current(), []);

  return (
    <div
      data-app-frame="three-column"
      className="relative flex size-full min-h-0 flex-col overflow-hidden"
    >
      {activeView === "image-studio-hub" ? (
        <AppHeaderFrame sidebarOpen={sidebarOpen}>
          <div className="relative flex h-full items-center gap-3 pl-4" data-tauri-drag-region>
            {!isMacOsTauri() && (
              <button
                type="button"
                onClick={handleToggleSidebar}
                aria-expanded={sidebarOpen}
                aria-label={t(sidebarOpen ? "sidebar.closeSidebar" : "tooltip.openSidebar")}
                className="flex size-8 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground [-webkit-app-region:no-drag]"
              >
                {sidebarOpen ? (
                  <PanelLeftClose className="size-4" />
                ) : (
                  <PanelLeft className="size-4" />
                )}
              </button>
            )}
            <MacOsTitleBarToggle
              sidebarOpen={sidebarOpen}
              onToggle={handleToggleSidebar}
              onOpenSettings={() => onOpenSettings()}
              appUpdate={appUpdate}
            />
            <span className="pointer-events-none flex-1 text-sm font-medium">
              {t("settings.navImageStudio")}
            </span>
            <WindowsTitleBar controlsOnly />
          </div>
        </AppHeaderFrame>
      ) : (
        <AppWorkbenchChrome
          windowControls={<WindowsTitleBar controlsOnly />}
          navigationActions={
            <MacOsTitleBarToggle
              sidebarOpen={sidebarOpen}
              onToggle={handleToggleSidebar}
              onOpenSettings={() => onOpenSettings()}
              appUpdate={appUpdate}
            />
          }
          settings={settings}
          sidebarOpen={sidebarOpen}
          onOpenSettings={onOpenSettings}
          onToggleTheme={onToggleTheme}
          onOpenSidebar={handleToggleSidebar}
          history={navigationHistory}
          leadingActions={
            activeView === "chat" && hasConversationReply && !workbenchHasMultiplePanes ? (
              <ConversationViewTabs
                active={renderedConversationView}
                onChange={setActiveConversationView}
              />
            ) : null
          }
          trailingActions={
            <ProjectToolsPanelToggle
              isOpen={rightDockOpen}
              sessionCount={projectTerminalSessions.length}
              disabledMessage={projectToolsUserDisabledMessage}
              onToggle={() => setRightDockOpen((open) => !open)}
            />
          }
        />
      )}
      <div
        data-app-workbench-body=""
        className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden"
      >
        {workbenchDragGhost}
        <RunAttentionNotifier
          sidebarStore={sidebarStore}
          approvalStore={conversationRuntimeRegistry.approvals}
          questionStore={conversationRuntimeRegistry.questions}
          unreadStore={unreadConversationStore}
          visibleConversationId={activeView === "chat" ? currentConversationId : ""}
          enabled={settings.customSettings.runNotifications}
          completionSound={settings.customSettings.runCompletionSound}
        />
        {/* ---- Left column: navigation/sidebar ---- */}
        <ChatSidebarContainer
          pinnedOrder={settings.system.sidebarPinnedOrder}
          onReorderPinned={(sidebarPinnedOrder) =>
            setSettings((previous) => ({
              ...previous,
              system: { ...previous.system, sidebarPinnedOrder },
            }))
          }
          projectOrder={settings.system.workspaceProjectOrder}
          onReorderProjects={(workspaceProjectOrder) =>
            setSettings((previous) => ({
              ...previous,
              system: { ...previous.system, workspaceProjectOrder },
            }))
          }
          store={sidebarStore}
          approvalStore={conversationRuntimeRegistry.approvals}
          questionStore={conversationRuntimeRegistry.questions}
          unreadStore={unreadConversationStore}
          currentConversationId={currentConversationId}
          isOpen={sidebarOpen}
          fontScale={settings.customSettings.fontScale.sidebar}
          conversationSearchRequestKey={conversationSearchRequestKey}
          getCommandPaletteActions={getCommandPaletteActions}
          getCommandPaletteFiles={getCommandPaletteFiles}
          activeView={activeView}
          showProjects={isAgentMode}
          projects={workspaceProjects}
          workspaceProjectGroups={workspaceProjectGroups}
          activeProjectId={activeWorkspaceProject?.id ?? ""}
          missingProjectPathKeys={missingWorkspaceProjectPathKeys}
          projectsCollapsed={settings.customSettings.chatSidebar.projectsCollapsed}
          workspaceFolderDropActive={isWorkspaceFolderDropActive}
          recentCollapsed={settings.customSettings.chatSidebar.recentCollapsed}
          onProjectsCollapsedChange={handleSidebarProjectsCollapsedChange}
          onRecentCollapsedChange={handleSidebarRecentCollapsedChange}
          onCreateProject={handleOpenCreateWorkspaceProject}
          onCreateWorkspaceGroup={handleCreateWorkspaceGroup}
          onRenameWorkspaceGroup={handleRenameWorkspaceGroup}
          onDeleteWorkspaceGroup={handleDeleteWorkspaceGroup}
          onMoveProjectToGroup={handleMoveWorkspaceProjectToGroup}
          onToggleWorkspaceGroupCollapsed={handleToggleWorkspaceGroupCollapsed}
          onSelectProject={handleSelectWorkspaceProject}
          onNewConversationForProject={handleNewConversationForProject}
          onBrowseProjectInFileTree={handleBrowseWorkspaceProjectInFileTree}
          onBrowseProjectInSystemFileManager={handleBrowseWorkspaceProjectInSystemFileManager}
          onOpenProjectInEditor={handleOpenWorkspaceProjectInEditor}
          onConfigureProject={setProjectSettingsProject}
          onSetProjectPinned={handleSetWorkspaceProjectPinned}
          onRemoveProject={handleRemoveWorkspaceProject}
          onArchiveProject={handleArchiveWorkspaceProject}
          onUnarchiveProject={handleUnarchiveWorkspaceProject}
          archivedProjectPathKeys={archivedWorkspaceProjectPathKeys}
          onNewConversation={() => {
            setActiveView("chat");
            if (activeView !== "chat" && isDraftConversation) {
              return;
            }
            handleNewConversation();
          }}
          onSelectConversation={(id, options) => {
            setActiveView("chat");
            handleSelectConversation(id, options);
          }}
          onConversationDeleted={handleConversationDeleted}
          onConversationCwdChanged={handleConversationCwdChanged}
          onConversationWorkbenchDragIntent={
            sessionWorkbench.enabled ? handleConversationWorkbenchDragIntent : undefined
          }
          onConversationOpenInWorkbenchSplit={
            sessionWorkbench.enabled ? handleOpenConversationInSplit : undefined
          }
          onProjectWorkbenchDragIntent={
            sessionWorkbench.enabled ? handleProjectWorkbenchDragIntent : undefined
          }
          canShareConversations={canShareHistory}
          sharedConversationCount={sharedHistoryItems.length}
          onShareConversation={handleOpenShareModal}
          onOpenSharedConversations={handleOpenSharedHistoryManager}
          sidebarShortcuts={settings.customSettings.sidebarShortcuts}
          onOpenSettings={onOpenSettings}
          appUpdate={appUpdate}
          onOpenResourceHub={(resource) => {
            cacheActiveComposerDraft();
            setRightDockOpen(false);
            setActiveView(`${resource}-hub`);
          }}
        />

        <WorkspacePanelGroup
          open={activeView === "chat" && rightDockOpen}
          width={settings.customSettings.rightDock.width}
          onWidthChange={handleRightDockWidthChange}
          onClose={() => setRightDockOpen(false)}
          immediate={activeView !== "chat"}
        >
          <WorkspaceMainPanel>
            {/* ---- Center column: workbench chrome + conversation surfaces ---- */}
            <div
              data-app-frame-column="main"
              className="relative flex flex-col min-h-0 min-w-0 flex-1 overflow-hidden"
            >
              {workspaceCreateModalOpen ? (
                <WorkspaceCloneModal
                  initialParent={activeWorkspaceProjectPath || workdir}
                  onOpenFolder={handleOpenWorkspaceFolder}
                  onClone={handleCloneWorkspaceProject}
                  onClose={() => setWorkspaceCreateModalOpen(false)}
                  onLoadBranches={handleLoadWorkspaceRemoteBranches}
                />
              ) : null}
              <WorkspaceCloneTaskOverlayAdapter onOpenWorkspace={handleOpenClonedWorkspace} />

              {shareConversation ? (
                <HistoryShareModal
                  conversation={shareConversation}
                  share={shareStatus}
                  isLoading={shareLoading}
                  isUpdating={shareUpdating}
                  errorMessage={shareError}
                  shareOrigin={sharedManagerShareOrigin}
                  shareBackendUrl={shareBackendUrl}
                  shareOriginPort={sharedManagerShareOriginPort}
                  shareOriginLoading={sharedManagerGatewayUrlLoading}
                  onToggle={handleToggleHistoryShare}
                  onRedactToolContentChange={handleSetShareRedactToolContent}
                  onClose={handleCloseShareModal}
                />
              ) : null}

              {sharedManagerOpen ? (
                <SharedHistoryManagerModal
                  conversations={sharedHistoryItems}
                  statuses={sharedManagerStatuses}
                  loadingIds={sharedManagerLoadingIds}
                  updatingIds={sharedManagerUpdatingIds}
                  errors={sharedManagerErrors}
                  shareOrigin={sharedManagerShareOrigin}
                  shareBackendUrl={shareBackendUrl}
                  shareOriginPort={sharedManagerShareOriginPort}
                  shareOriginLoading={sharedManagerGatewayUrlLoading}
                  onRefresh={handleRefreshSharedHistoryStatuses}
                  onLoadStatus={handleLoadSharedHistoryStatus}
                  onDisableShare={handleDisableSharedHistory}
                  onSetRedactToolContent={handleSetSharedHistoryRedactToolContent}
                  onClose={() => setSharedManagerOpen(false)}
                />
              ) : null}

              {confirmDialog}

              {/* ---- Main content ----
            字体缩放仅作用于聊天视图：Skills/MCP Hub 页面存在大量未迁移的固定
            像素字号，整列缩放会造成混排（聊天区设置也只应影响聊天区）。 */}
              <ApplicationView
                activeView={activeView}
                settings={settings}
                setSettings={setSettings}
                resourceHost={resourceHost}
                kbrainSettings={kbrainSettingsAdapter}
                imageStudioHost={
                  imageStudioHost
                    ? {
                        ...imageStudioHost,
                        onOpenSettings: () => onOpenSettings("image-studio"),
                        // Desktop hub views have no app header, so the page carries the toggle.
                        headerActions: (
                          <ThemeToggleButton theme={settings.theme} onToggle={onToggleTheme} />
                        ),
                      }
                    : undefined
                }
                isAgentMode={isAgentMode}
                initialSkills={availableSkills}
                initialSkillsRootDir={skillsRootDir}
                className="relative flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
                chatClassName="zone-font-scale"
                chatStyle={
                  {
                    "--zone-font-scale": settings.customSettings.fontScale.chat,
                  } as CSSProperties
                }
                chat={{ content: chatContent }}
                onOpenView={setActiveView}
                workspaceOverlays={
                  <WorkspaceOverlayHost
                    locale={settings.locale}
                    theme={effectiveTheme}
                    workspaceEditorMounted={workspaceOverlays.workspaceEditorMounted}
                    workspaceEditorOpenRequest={workspaceOverlays.workspaceEditorOpenRequest}
                    workspaceEditorCloseRequestId={workspaceOverlays.workspaceEditorCloseRequestId}
                    workspaceEditorOpen={workspaceOverlays.workspaceEditorOpen}
                    workspaceEditorCleanupPending={workspaceOverlays.workspaceEditorCleanupPending}
                    onWorkspaceEditorPreviewFile={workspaceOverlays.openWorkspaceFilePreview}
                    onWorkspaceEditorInsertCodeMention={handleInsertCodeMention}
                    onWorkspaceEditorHide={workspaceOverlays.handleWorkspaceEditorHide}
                    onWorkspaceEditorClose={workspaceOverlays.handleWorkspaceEditorClosed}
                    workspaceFilePreviewMounted={workspaceOverlays.workspaceFilePreviewMounted}
                    workspaceFilePreviewOpenRequest={
                      workspaceOverlays.workspaceFilePreviewOpenRequest
                    }
                    workspaceFilePreviewOpen={workspaceOverlays.workspaceFilePreviewOpen}
                    onWorkspaceFilePreviewOpenEditor={workspaceOverlays.openWorkspaceEditorFile}
                    onWorkspaceFilePreviewRequestClose={
                      workspaceOverlays.requestWorkspaceFilePreviewClose
                    }
                    onWorkspaceFilePreviewClose={workspaceOverlays.handleWorkspaceFilePreviewClosed}
                    workspaceSshTerminalMounted={workspaceOverlays.workspaceSshTerminalMounted}
                    workspaceSshTerminalOpenRequest={
                      workspaceOverlays.workspaceSshTerminalOpenRequest
                    }
                    workspaceSshTerminalOpen={workspaceOverlays.workspaceSshTerminalOpen}
                    terminalProjectPathKey={terminalProjectPathKey}
                    terminalClient={tauriTerminalClient}
                    sftpClient={tauriSftpClient}
                    terminalSessions={terminalSessions}
                    onWorkspaceSshTerminalHide={() =>
                      workspaceOverlays.setWorkspaceSshTerminalOpen(false)
                    }
                    onSshTerminalOpenFile={workspaceOverlays.handleOpenSftpFile}
                    sshTerminalPaneLeasedSessionIds={leasedDockSessionIds}
                    onSshTerminalFocusLeasedSession={
                      sessionWorkbench.enabled ? focusWorkbenchTerminalPane : undefined
                    }
                    onSshTerminalSessionTabDragStart={
                      sessionWorkbench.enabled ? handleSshTerminalTabDragIntent : undefined
                    }
                  />
                }
              />
            </div>
          </WorkspaceMainPanel>
          <WorkspaceToolsPanel>
            <RightDockPanel
              isOpen={activeView === "chat" && rightDockOpen}
              onClose={() => setRightDockOpen(false)}
              fontScale={settings.customSettings.fontScale.rightDock}
              projectPathKey={terminalProjectPathKey}
              cwd={terminalProjectPath}
              workspaceProject={activeWorkspaceProject}
              workspaceProjectRootClient={desktopWorkspaceProjectRootClient}
              workspaceRootRevision={workspaceRootRevision}
              sessions={terminalSessions}
              sessionsLoaded={terminalSessionsLoaded}
              leasedSessionIds={leasedDockSessionIds}
              leasedTools={leasedDockTools}
              theme={effectiveTheme}
              disabledMessage={projectToolsDisabledMessage}
              terminalDisabledMessage={terminalDisabledMessage}
              projectState={rightDockProjectState}
              fileTreeState={rightDockFileTreeState}
              sshHosts={settings.ssh.hosts}
              associatedSshHostIds={associatedSshHostIds}
              client={tauriTerminalClient}
              gitClient={tauriGitClient}
              gitWriteEnabled
              textGenerationClient={projectToolTextGenerationClient}
              tunnelClient={projectToolTunnelClient}
              tunnelEnabled={tunnelEnabled}
              tunnelDisabledMessage={tunnelDisabledMessage}
              tunnelPublicBaseUrl={buildGatewayPublicBaseUrl(
                settings.remote.gatewayUrl,
                settings.remote.gatewayPort,
              )}
              browserClient={embeddedBrowserClient}
              pluginsClient={dockPluginsClient}
              htmlPreviews={dockHtmlPreviews}
              workspaceActivityClient={tauriWorkspaceActivityClient}
              onProjectStateChange={handleRightDockProjectStateChange}
              onFileTreeStateChange={handleRightDockFileTreeStateChange}
              onSshProjectHostIdsChange={handleSshProjectHostIdsChange}
              onOpenSshSession={handleOpenSshTerminal}
              onSessionsChange={handleRightDockSessionsChange}
              onTerminalTabDragStart={
                sessionWorkbench.enabled ? handleTerminalTabWorkbenchDragIntent : undefined
              }
              onNewTerminalDragStart={
                sessionWorkbench.enabled ? handleNewTerminalWorkbenchDragIntent : undefined
              }
              onOpenTerminalInWorkbench={
                sessionWorkbench.enabled ? handleOpenTerminalInWorkbenchSplit : undefined
              }
              onToolDragStart={
                sessionWorkbench.enabled && terminalProjectPathKey
                  ? handleToolWorkbenchDragIntent
                  : undefined
              }
              onOpenToolInWorkbench={
                sessionWorkbench.enabled && terminalProjectPathKey
                  ? handleOpenToolInWorkbenchSplit
                  : undefined
              }
              onOpenNewTerminalInWorkbench={
                sessionWorkbench.enabled ? handleOpenNewTerminalInWorkbenchSplit : undefined
              }
              onSessionGhost={verifyTerminalSessionAlive}
              onInsertFileMention={handleRightDockInsertFileMention}
              onOpenFile={handleOpenWorkspaceFile}
              gitReviewFocusRequest={gitReviewFocusRequest}
              onGitReviewFocusRequestHandled={handleGitReviewFocusRequestHandled}
              onInsertCodeReviewSkill={
                codeReviewSkill ? handleRightDockInsertCodeReviewSkill : undefined
              }
              onInsertCommitMention={handleRightDockInsertCommitMention}
              onInsertGitFileMention={handleRightDockInsertGitFileMention}
              onInsertComposerSegments={handleRightDockInsertComposerSegments}
            />
          </WorkspaceToolsPanel>
        </WorkspacePanelGroup>
      </div>
      <OnboardingHost
        settings={settings}
        setSettings={setSettings}
        autoStart={onboardingAutoStart === true}
        ready={modelCatalogReady}
        loadSessionCount={countKBrainSessions}
        workspace={onboardingWorkspace}
        onInsertPrompt={handleEmptyStateSuggestion}
      />
      {projectSettingsProject ? (
        <WorkspaceProjectSettingsModal
          project={projectSettingsProject}
          settings={settings}
          skills={availableSkills}
          rootClient={desktopWorkspaceProjectRootClient}
          trustClient={folderTrustClient}
          onClose={() => setProjectSettingsProject(null)}
          onRenameProject={(name) => {
            commitWorkspaceProjectRename(projectSettingsProject, name);
          }}
          onSave={(draft) => {
            setSettings((prev) =>
              updateWorkspaceResourceSettings(prev, projectSettingsProject.path, draft),
            );
          }}
        />
      ) : null}
    </div>
  );
}
