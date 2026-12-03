// StartSession (K-brain capability model_child_sessions): the model opens a child session
// for a task. K-brain asks the user first when the model only suggests it, and its tool
// result names the child session it started. Field names stay in this file so a protocol
// rename touches one place.

import { readSessionRole, type SessionRole } from "../settings/roles";

export const START_SESSION_TOOL_NAME = "StartSession";

/** K-brain /v1/health capability: run option child_sessions, summaries with active_run. */
export const KBRAIN_MODEL_CHILD_SESSIONS_CAPABILITY = "model_child_sessions";

/** The reason an answer carries when the user wants the task done in this conversation. */
export const START_SESSION_DO_HERE_REASON = "do_here";

/**
 * What the suggestion card shows: K-brain's `detail`. Only a request carrying it is the
 * suggestion; the WebUI gets the same object from the desktop's or Gateway's approval mark.
 */
export type StartSessionApprovalDetail = {
  kind: "start_session";
  title: string;
  brief: string;
  reason?: string;
  /**
   * The role the child would work in (capability agent_roles): K-brain's snapshot from before
   * it asked, which is also what an approval starts the child with.
   */
  role?: SessionRole;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** K-brain's `detail` of a permission request; undefined for any other kind. */
export function readStartSessionApprovalDetail(
  value: unknown,
): StartSessionApprovalDetail | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind !== "start_session") return undefined;
  const reason = text(record.reason);
  const role = readSessionRole(record.role);
  return {
    kind: "start_session",
    title: text(record.title),
    brief: text(record.brief),
    ...(reason ? { reason } : {}),
    ...(role ? { role } : {}),
  };
}

/** The child session a StartSession result names. */
type StartSessionResult = {
  /** K-brain session ID of the child. */
  sessionId: string;
  title: string;
  /** The child's first turn, to attach to. */
  clientRequestId: string;
  /** Empty for "already_started". */
  runId: string;
  /**
   * K-brain ran the same call again in the turn and the child already existed: nothing new
   * started, so there is no run to attach to.
   */
  alreadyStarted?: true;
  /** The role the child was started with (capability agent_roles). */
  role?: SessionRole;
};

/**
 * Reads a StartSession result. A started (or already started) child is a JSON object;
 * declining, "do it here" and failures are plain text, for which this returns null, as for an
 * unknown status.
 */
export function parseStartSessionResult(output: string): StartSessionResult | null {
  const trimmed = output.trim();
  if (!trimmed.startsWith("{")) return null;
  let value: unknown;
  try {
    value = JSON.parse(trimmed);
  } catch {
    return null;
  }
  if (!value || typeof value !== "object") return null;
  const record = value as Record<string, unknown>;
  const sessionId = text(record.session_id);
  const clientRequestId = text(record.client_request_id);
  const alreadyStarted = record.status === "already_started";
  if ((record.status !== "started" && !alreadyStarted) || !sessionId || !clientRequestId) {
    return null;
  }
  const role = readSessionRole(record.role);
  return {
    sessionId,
    title: text(record.title),
    clientRequestId,
    runId: text(record.run_id),
    ...(alreadyStarted ? { alreadyStarted: true as const } : {}),
    ...(role ? { role } : {}),
  };
}
