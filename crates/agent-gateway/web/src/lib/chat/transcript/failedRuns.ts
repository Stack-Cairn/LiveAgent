import { readTurnErrorDetail } from "@liveagent/ui/lib/chat/turnError";
import { recordTurnFailure } from "@liveagent/ui/lib/diagnostics/turnFailures";
import { type ConversationStreamEvent, readEventTime } from "@/lib/chat/stream/streamTypes";
import type { ChatEntry } from "@/lib/chatUi";

/** The fields of a `run_finished` event the transcript store reads. */
export type RunFinishedPayload = {
  status?: string;
  message?: string;
  reason?: string;
  error_code?: string;
  // The backend's classification of the failure: `error_detail` from a
  // Gateway-run K-brain, `errorDetail` from a desktop error event.
  error_detail?: unknown;
  errorDetail?: unknown;
};

/**
 * What the error event of a failed run carries besides its message: the text
 * as the backend sent it, its classification, and the Gateway's time.
 */
export function failedRunFields(payload: RunFinishedPayload, event: ConversationStreamEvent) {
  return {
    rawMessage: payload.message,
    errorDetail: payload.error_detail ?? payload.errorDetail,
    at: readEventTime(event),
  };
}

/**
 * A turn the desktop ran and failed ends as a completed run: the failure is on
 * the meta of the projection's last round, and no error event or failed
 * run_finished follows. Record it from the projection so a WebUI diagnostics
 * export contains it; each run is recorded once. Only the first assistant
 * entry of a round carries its meta, so entries without one are skipped.
 */
export function recordProjectedFailure(
  entries: ChatEntry[],
  runId: string,
  event: ConversationStreamEvent,
) {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entry = entries[index];
    if (entry?.kind !== "assistant" || !entry.meta) continue;
    const meta = entry.meta;
    const error = meta.stopReason === "error" ? meta.errorMessage?.trim() : "";
    if (!error) return;
    recordTurnFailure(
      {
        surface: "webui",
        error,
        errorDetail: readTurnErrorDetail(meta.errorDetail) ?? null,
        ...(meta.provider ? { providerId: meta.provider } : {}),
        ...(meta.model ? { model: meta.model } : {}),
        runId,
      },
      readEventTime(event),
    );
    return;
  }
}
