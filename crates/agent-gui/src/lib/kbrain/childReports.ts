// K-brain child session reports (capability child_reports), read in one place so a renamed
// field only changes here and in types.ts. Backends without the capability send none of these
// fields, so every reader returns nothing and the phase-2 behaviour stays as it was.

import { type ChildReportRef, readChildReportRefs } from "@liveagent/ui/lib/chat/childReports";
import type { SidebarConversation } from "@liveagent/ui/lib/sidebar/types";
import type { KBrainEvent, KBrainMessage, KBrainParentRunRef, KBrainSession } from "./types";

const RUN_TERMINAL_EVENTS = new Set(["run.completed", "run.failed", "run.cancelled"]);

/** The children a background message reports on; only K-brain's own field marks one. */
export function kbrainMessageChildReports(message: KBrainMessage): ChildReportRef[] | undefined {
  return message.origin === "background" ? readChildReportRefs(message.child_reports) : undefined;
}

/** A summary's pending reports and hold; always both keys, so a cleared value replaces the old. */
export function kbrainSessionChildReports(
  session: Pick<KBrainSession, "pending_child_reports" | "child_reports_held">,
): Pick<SidebarConversation, "pendingChildReports" | "childReportsHeld"> {
  return {
    pendingChildReports: readChildReportRefs(session.pending_child_reports),
    childReportsHeld: session.child_reports_held === true ? true : undefined,
  };
}

/** The parent run a child run's terminal event says its end started (`parent_run`). */
export function kbrainParentRunOf(
  event: Pick<KBrainEvent, "type" | "payload">,
): { sessionId: string; clientRequestId: string } | undefined {
  if (!RUN_TERMINAL_EVENTS.has(event.type)) return undefined;
  const ref = (event.payload as { parent_run?: Partial<KBrainParentRunRef> } | undefined)
    ?.parent_run;
  const sessionId = typeof ref?.session_id === "string" ? ref.session_id.trim() : "";
  const clientRequestId =
    typeof ref?.client_request_id === "string" ? ref.client_request_id.trim() : "";
  return sessionId && clientRequestId ? { sessionId, clientRequestId } : undefined;
}
