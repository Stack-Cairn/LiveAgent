/**
 * Records failed chat turns into the diagnostics capture.
 *
 * A failed turn reaches the UI as transcript state, never through
 * `console.error`, so without this call the export bundle would not contain
 * the one error the user is reporting. The raw backend error is not redacted
 * by K-brain (it can carry the endpoint, an IP or an echoed request body); the
 * capture scrubs and clips it when it is stored.
 */
import type { TurnErrorDetail } from "../chat/turnError";
import { getDiagnosticsCapture, TURN_FAILURE_SOURCE } from "./recentErrors";

export type TurnFailureSurface = "desktop" | "webui";

export type TurnFailureRecord = {
  surface: TurnFailureSurface;
  /** The error exactly as the backend reported it. */
  error: string;
  errorDetail?: TurnErrorDetail | null;
  providerId?: string;
  model?: string;
  /** Run id when known; used to record each failed run once. */
  runId?: string;
};

const DEDUP_WINDOW_MS = 2000;
const MAX_REMEMBERED = 64;
const seen = new Map<string, number>();

function alreadyRecorded(key: string, now: number): boolean {
  const last = seen.get(key);
  if (last !== undefined && (key.startsWith("run:") || now - last < DEDUP_WINDOW_MS)) return true;
  seen.set(key, now);
  if (seen.size > MAX_REMEMBERED) {
    const oldest = seen.keys().next().value;
    if (oldest !== undefined) seen.delete(oldest);
  }
  return false;
}

/** One line per failure: `key=value` facts first, the raw error last. */
export function formatTurnFailure(record: TurnFailureRecord): string {
  const detail = record.errorDetail;
  const facts = [
    `surface=${record.surface}`,
    record.providerId ? `provider=${record.providerId}` : "",
    record.model ? `model=${record.model}` : "",
    detail?.kind ? `kind=${detail.kind}` : "",
    detail?.stage ? `stage=${detail.stage}` : "",
    detail?.upstreamStatus ? `status=${detail.upstreamStatus}` : "",
  ].filter(Boolean);
  return `${facts.join(" ")} error=${record.error.trim() || "unknown"}`;
}

export function recordTurnFailure(record: TurnFailureRecord, now: number = Date.now()): void {
  const capture = getDiagnosticsCapture();
  if (!capture) return;
  const key = record.runId ? `run:${record.runId}` : `text:${record.surface}:${record.error}`;
  if (alreadyRecorded(key, now)) return;
  capture.record({
    level: "error",
    source: TURN_FAILURE_SOURCE,
    message: formatTurnFailure(record),
    at: now,
  });
}

/** Test hook: forget which failures were already recorded. */
export function resetTurnFailureDedup(): void {
  seen.clear();
}
