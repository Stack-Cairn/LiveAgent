// Sidebar 状态层的端无关结构。平台差异只能进入各端 backend adapter。
// 时间戳统一为 epoch milliseconds；Web adapter 会先归一化网关的秒级字段。

import type { ChildReportRef } from "../chat/childReports";
import type { SessionRole } from "../settings/roles";

export type SidebarConversation = {
  id: string;
  title: string;
  providerId: string;
  model: string;
  sessionId?: string;
  cwd?: string;
  messageCount?: number;
  createdAt: number;
  updatedAt: number;
  isPinned?: boolean;
  pinnedAt?: number | null;
  isShared?: boolean;
  /** Archived conversations are only listed in the archived view. */
  isArchived?: boolean;
  selectedModelJson?: string;
  /** Backend session ID of the conversation this one was branched from. */
  forkedFromSessionId?: string;
  /** Local ID of the parent conversation of a child session. */
  parentId?: string;
  /** Who started the child session. */
  origin?: "user" | "model";
  /** Nesting depth; omitted for top-level conversations. */
  depth?: number;
  /** A turn another process (the kn terminal UI) is running in this session. */
  externalRun?: SidebarExternalRun;
  /**
   * The turn the desktop's K-brain is running in this session (K-brain capability
   * model_child_sessions). Only the desktop's own sync sets it; the desktop re-attaches to it.
   */
  activeRun?: { clientRequestId: string; awaitingUser?: boolean };
  /**
   * K-brain's `delegation.state` of a model-started child (desktop sync only). "reported": the
   * task finished and its report went to the parent. Any other value reads as "interrupted":
   * not running and not a normal completion.
   */
  delegationState?: "running" | "finished" | "reported" | "interrupted";
  /** Child session reports the model has not seen yet (K-brain child_reports). */
  pendingChildReports?: ChildReportRef[];
  /** The reports wait for the user's next message instead of starting a run by themselves. */
  childReportsHeld?: boolean;
  /**
   * The role the session was created with (K-brain session_roles). It never changes, so a
   * summary without it keeps the row's value, like parentId.
   */
  role?: SessionRole;
  // Local-only draft/persisting row; survives authoritative reconciles until
  // the backend confirms (an upsert event clears it) or it is removed locally.
  isPending?: boolean;
};

export type SidebarExternalRun = {
  /** kn, kn run, or another backend. */
  client: string;
  startedAt: number;
};

export function sameExternalRun(left?: SidebarExternalRun, right?: SidebarExternalRun): boolean {
  return left === right || (left?.client === right?.client && left?.startedAt === right?.startedAt);
}

export type SidebarWorkdirSummary = {
  path: string;
  conversationCount: number;
  updatedAt: number;
};

// "all" is used by backends whose sessions are globally scoped; "none" means
// agent mode with no project selected and resolves to an empty list locally.
export type SidebarScope =
  | { kind: "workdir"; cwd: string }
  | { kind: "unscoped" }
  | { kind: "all" }
  | { kind: "none" };

export type SidebarListStatus = "initial" | "loading" | "syncing" | "ready";

export type SidebarErrorCode =
  | "listFailed"
  | "loadMoreFailed"
  | "renameFailed"
  | "renameBlockedRunning"
  | "pinFailed"
  | "moveFailed"
  | "moveBlockedRunning"
  | "deleteFailed"
  | "archiveFailed"
  | "deleteBlockedRunning";

export type SidebarMutationKind = "rename" | "pin" | "move" | "delete" | "archive";

export type SidebarRunningItem = {
  conversationId: string;
  workdir?: string | null;
  updatedAt?: number;
};

export type SidebarBackendEvent =
  | {
      kind: "reset";
      conversations: SidebarConversation[];
      workdirs?: SidebarWorkdirSummary[];
      sourceIdentity?: string;
    }
  | {
      kind: "upsert";
      conversationId: string;
      conversation: SidebarConversation;
      /** Complete projection from the ordered snapshot/change stream. */
      authoritative?: boolean;
    }
  | { kind: "delete"; conversationId: string; authoritative?: boolean }
  | { kind: "workdirs"; workdirs: SidebarWorkdirSummary[] }
  | {
      kind: "running";
      conversationId: string;
      workdir?: string | null;
      updatedAt?: number;
    }
  | { kind: "idle"; conversationId: string; updatedAt?: number };
