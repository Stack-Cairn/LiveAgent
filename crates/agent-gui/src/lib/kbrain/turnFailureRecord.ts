import type { TurnErrorDetail } from "@liveagent/ui/lib/chat/turnError";
import { recordTurnFailure } from "@liveagent/ui/lib/diagnostics/turnFailures";

/**
 * The run K-brain accepted for a turn, keyed by the turn's params object. It
 * lets the turn's wrapper name the run of a failure whether the turn returned
 * or threw, without adding a field to the returned message.
 */
export const acceptedRunIds = new WeakMap<object, string>();

/**
 * Puts a failed turn into the diagnostics capture. This is the data path every
 * desktop turn takes (chat, scheduled tasks, turns synced to the Gateway), so
 * the failure is recorded once whether or not a transcript renders it.
 */
export function recordDesktopTurnFailure(
  params: { model: { provider: string; model: string } },
  error: string,
  errorDetail?: TurnErrorDetail | null,
) {
  try {
    // Absent when the turn failed before K-brain accepted a run.
    const runId = acceptedRunIds.get(params);
    recordTurnFailure({
      surface: "desktop",
      error,
      errorDetail,
      providerId: params.model.provider,
      // The request's own model id: a failure message K-brain synthesises
      // names its model as "<model> @ <provider>".
      model: params.model.model,
      ...(runId ? { runId } : {}),
    });
  } catch {
    // Diagnostics must never change the outcome of a turn.
  }
}
