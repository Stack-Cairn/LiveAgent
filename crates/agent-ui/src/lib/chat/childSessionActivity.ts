// What the transcript needs to know about child sessions: the StartSession card shows its
// child's state and opens it, a delegated task links back to its parent, and a parent lists the
// child reports its model has not seen yet. Each host's
// sidebar publishes its rows and run state here; the cards read it. The store is module-level
// because the transcript components have no route to the sidebar's props.

import { useEffect, useSyncExternalStore } from "react";
import type { SidebarConversation } from "../sidebar/types";
import type { ChildReportRef } from "./childReports";

const NO_REPORTS: readonly ChildReportRef[] = [];

type ChildSessionActivity = {
  /** Conversation shown in the main pane. */
  currentId: string;
  /** Listed conversations by ID. */
  byId: ReadonlyMap<string, SidebarConversation>;
  /** Listed conversations by backend session ID (K-brain session). */
  bySessionId: ReadonlyMap<string, SidebarConversation>;
  running: ReadonlySet<string>;
  /** Conversations waiting on the user: an approval or a question. */
  awaiting: ReadonlySet<string>;
  /** A conversation for a backend session the list has not loaded (desktop mapping). */
  resolveSessionId?: (sessionId: string) => string | undefined;
  open?: (conversationId: string) => void;
};

const EMPTY: ChildSessionActivity = {
  currentId: "",
  byId: new Map(),
  bySessionId: new Map(),
  running: new Set(),
  awaiting: new Set(),
};

let activity = EMPTY;
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const getActivity = () => activity;

export type ChildSessionStatus = "running" | "awaiting" | "interrupted" | "finished" | "reported";

type ChildSessionCardState = {
  conversationId?: string;
  title?: string;
  /** The child's role from its summary (K-brain session_roles). */
  role?: SidebarConversation["role"];
  status: ChildSessionStatus;
  open?: () => void;
};

/** Deepest level whose model gets StartSession; a third-level session (depth 2) has none. */
const MAX_STARTING_DEPTH = 1;

/**
 * The most active of what this host knows (its running set, approvals and questions) and what
 * K-brain's summary says (active_run, delegation.state; desktop sync only). "reported": the
 * delegated task ended and K-brain queued or delivered its report to the parent.
 */
function childSessionStatus(
  value: ChildSessionActivity,
  conversationId: string,
  row: SidebarConversation | undefined,
): ChildSessionStatus {
  if (value.awaiting.has(conversationId) || row?.activeRun?.awaitingUser) return "awaiting";
  if (
    value.running.has(conversationId) ||
    row?.externalRun ||
    row?.activeRun ||
    row?.delegationState === "running"
  ) {
    return "running";
  }
  if (row?.delegationState === "reported") return "reported";
  return row?.delegationState === "interrupted" ? "interrupted" : "finished";
}

/** The state of the child session a StartSession call started (K-brain session ID). */
function childSessionCardState(
  value: ChildSessionActivity,
  sessionId: string,
): ChildSessionCardState {
  const row = value.bySessionId.get(sessionId);
  const conversationId = row?.id ?? value.resolveSessionId?.(sessionId);
  if (!conversationId) return { status: "finished" };
  const status = childSessionStatus(value, conversationId, row);
  const open = value.open;
  return {
    conversationId,
    ...(row?.title ? { title: row.title } : {}),
    ...(row?.role ? { role: row.role } : {}),
    status,
    ...(open ? { open: () => open(conversationId) } : {}),
  };
}

export function useChildSessionCard(sessionId: string): ChildSessionCardState {
  const value = useSyncExternalStore(subscribe, getActivity, getActivity);
  return childSessionCardState(value, sessionId.trim());
}

/** The parent of a conversation (the current one when `conversationId` is omitted). */
export function useParentConversation(
  conversationId?: string,
): { id: string; title?: string; open?: () => void } | null {
  const value = useSyncExternalStore(subscribe, getActivity, getActivity);
  const parentId = value.byId.get(conversationId || value.currentId)?.parentId?.trim();
  if (!parentId) return null;
  const open = value.open;
  const title = value.byId.get(parentId)?.title;
  return {
    id: parentId,
    ...(title ? { title } : {}),
    ...(open ? { open: () => open(parentId) } : {}),
  };
}

/**
 * The reports a conversation's model has not seen yet, from its summary (K-brain child_reports);
 * `running`: a turn of it is going, which takes them at its next tool boundary.
 */
export function usePendingChildReports(conversationId: string): {
  reports: readonly ChildReportRef[];
  held: boolean;
  running: boolean;
} {
  const value = useSyncExternalStore(subscribe, getActivity, getActivity);
  const id = conversationId.trim();
  const row = value.byId.get(id);
  const status = childSessionStatus(value, id, row);
  return {
    reports: row?.pendingChildReports ?? NO_REPORTS,
    held: row?.childReportsHeld === true,
    running: status === "running" || status === "awaiting",
  };
}

/** The role a listed conversation's summary carries (K-brain session_roles); never changes. */
export function useConversationRole(conversationId: string): SidebarConversation["role"] {
  const value = useSyncExternalStore(subscribe, getActivity, getActivity);
  return value.byId.get(conversationId.trim())?.role;
}

/**
 * Whether a conversation's model can open child sessions (StartSession): not in a read-only
 * role's session and not in a third-level one. A conversation the list does not know (a draft)
 * can.
 */
export function useConversationCanStartSessions(conversationId: string): boolean {
  const value = useSyncExternalStore(subscribe, getActivity, getActivity);
  const row = value.byId.get(conversationId.trim());
  return row?.role?.access !== "readonly" && (row?.depth ?? 0) <= MAX_STARTING_DEPTH;
}

/** Publishes a sidebar's rows and run state for the cards; the last mounted sidebar wins. */
export function usePublishChildSessionActivity(input: {
  currentId: string;
  items: readonly SidebarConversation[];
  running: ReadonlySet<string>;
  approvals: ReadonlySet<string>;
  questions?: ReadonlySet<string>;
  resolveSessionId?: (sessionId: string) => string | undefined;
  open?: (conversationId: string) => void;
}) {
  const { currentId, items, running, approvals, questions, resolveSessionId, open } = input;
  useEffect(() => {
    const byId = new Map<string, SidebarConversation>();
    const bySessionId = new Map<string, SidebarConversation>();
    for (const item of items) {
      byId.set(item.id, item);
      const sessionId = item.sessionId?.trim();
      if (sessionId) bySessionId.set(sessionId, item);
    }
    const awaiting = new Set([...approvals, ...(questions ?? [])]);
    activity = { currentId, byId, bySessionId, running, awaiting, resolveSessionId, open };
    for (const listener of listeners) listener();
  }, [approvals, currentId, items, open, questions, resolveSessionId, running]);
  useEffect(
    () => () => {
      activity = EMPTY;
      for (const listener of listeners) listener();
    },
    [],
  );
}
