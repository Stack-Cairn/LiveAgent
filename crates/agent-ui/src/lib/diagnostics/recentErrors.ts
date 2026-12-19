/**
 * In-memory capture of recent warnings and errors for diagnostics export.
 *
 * Bounded ring buffers only: nothing is written to disk and nothing leaves the
 * process unless the user exports a bundle (where it is redacted again).
 * Only warn/error levels are captured; info/debug output is where content
 * tends to be logged during development.
 */

import type { DiagnosticsLogEntry } from "./bundle";
import {
  emptyRedactionCounts,
  type RedactionCounts,
  redactJson,
  redactText,
  totalRedactions,
} from "./redact";

const MAX_ENTRIES = 200;
/** `source` of a failed turn (see turnFailures.ts). */
export const TURN_FAILURE_SOURCE = "turn";
// Failed turns are what a report is about, so they are kept apart from the
// ring buffers: a burst of console errors after a failure cannot evict it.
const MAX_TURN_ENTRIES = 20;
const MAX_MESSAGE_CHARS = 2000;
// Text is scrubbed before it is clipped to MAX_MESSAGE_CHARS: a cut through the
// middle of a key would leave a fragment no pattern recognises. This larger
// bound only keeps the scrub itself cheap for very long messages.
const MAX_SCRUB_CHARS = MAX_MESSAGE_CHARS * 4;

type CaptureTarget = {
  console: Pick<Console, "error" | "warn">;
  addEventListener?: (type: string, listener: (event: unknown) => void) => void;
  removeEventListener?: (type: string, listener: (event: unknown) => void) => void;
};

export type DiagnosticsCapture = {
  errors(): DiagnosticsLogEntry[];
  log(): DiagnosticsLogEntry[];
  record(entry: Omit<DiagnosticsLogEntry, "at" | "redactions"> & { at?: number }): void;
  dispose(): void;
};

function stringifyArgument(value: unknown, counts: RedactionCounts): string {
  if (typeof value === "string") return value;
  if (value instanceof Error) return value.stack || `${value.name}: ${value.message}`;
  if (value === undefined) return "undefined";
  try {
    // Structured arguments are scrubbed by key before they are flattened.
    return JSON.stringify(redactJson(value, { counts }));
  } catch {
    return String(value);
  }
}

function formatConsoleArguments(
  args: readonly unknown[],
  counts: RedactionCounts = emptyRedactionCounts(),
): string {
  const text = args.map((arg) => stringifyArgument(arg, counts)).join(" ");
  const scrubbed = redactText(text.slice(0, MAX_SCRUB_CHARS), { counts });
  return scrubbed.length > MAX_MESSAGE_CHARS || text.length > MAX_SCRUB_CHARS
    ? `${scrubbed.slice(0, MAX_MESSAGE_CHARS)}…`
    : scrubbed;
}

export function createDiagnosticsCapture(
  target: CaptureTarget,
  now: () => number = Date.now,
): DiagnosticsCapture {
  const errorEntries: DiagnosticsLogEntry[] = [];
  const logEntries: DiagnosticsLogEntry[] = [];
  const turnEntries: DiagnosticsLogEntry[] = [];
  const push = (list: DiagnosticsLogEntry[], entry: DiagnosticsLogEntry) => {
    list.push(entry);
    if (list.length > MAX_ENTRIES) list.splice(0, list.length - MAX_ENTRIES);
  };
  const pushTurn = (entry: DiagnosticsLogEntry) => {
    turnEntries.push(entry);
    if (turnEntries.length <= MAX_TURN_ENTRIES) return;
    // Drop the oldest failure by time, not by arrival: a replayed session
    // records its old failures late and must not evict the current one.
    let oldest = 0;
    for (let index = 1; index < turnEntries.length; index += 1) {
      if (turnEntries[index].at < turnEntries[oldest].at) oldest = index;
    }
    turnEntries.splice(oldest, 1);
  };
  // Readers get one list in order of arrival, as if there were a single buffer.
  const arrival = new WeakMap<DiagnosticsLogEntry, number>();
  let arrivals = 0;
  const withTurns = (list: readonly DiagnosticsLogEntry[]) =>
    turnEntries.length === 0
      ? [...list]
      : [...list, ...turnEntries].sort(
          (left, right) => (arrival.get(left) ?? 0) - (arrival.get(right) ?? 0),
        );
  // `counts` carries what formatting already removed, so the export preview can
  // report it even though only scrubbed text is kept in memory.
  const store = (
    entry: Omit<DiagnosticsLogEntry, "at" | "redactions"> & { at?: number },
    counts: RedactionCounts,
  ) => {
    // One extra character keeps the ellipsis a clipped console message ends with.
    const message = redactText(entry.message.slice(0, MAX_SCRUB_CHARS), { counts }).slice(
      0,
      MAX_MESSAGE_CHARS + 1,
    );
    const complete: DiagnosticsLogEntry = {
      at: entry.at ?? now(),
      level: entry.level,
      source: entry.source,
      message,
      ...(totalRedactions(counts) > 0 ? { redactions: counts } : {}),
    };
    arrival.set(complete, arrivals++);
    if (complete.source === TURN_FAILURE_SOURCE) {
      pushTurn(complete);
      return;
    }
    push(logEntries, complete);
    if (complete.level === "error") push(errorEntries, complete);
  };
  const record: DiagnosticsCapture["record"] = (entry) => store(entry, emptyRedactionCounts());
  const recordArgs = (level: DiagnosticsLogEntry["level"], source: string, args: unknown[]) => {
    const counts = emptyRedactionCounts();
    store({ level, source, message: formatConsoleArguments(args, counts) }, counts);
  };

  const originalError = target.console.error;
  const originalWarn = target.console.warn;
  target.console.error = (...args: unknown[]) => {
    recordArgs("error", "console", args);
    originalError.apply(target.console, args);
  };
  target.console.warn = (...args: unknown[]) => {
    recordArgs("warn", "console", args);
    originalWarn.apply(target.console, args);
  };
  const onError = (event: unknown) => {
    const error = (event as { error?: unknown; message?: string }) ?? {};
    recordArgs("error", "window", [error.error ?? error.message ?? "Unknown error"]);
  };
  const onRejection = (event: unknown) => {
    const reason = (event as { reason?: unknown })?.reason;
    recordArgs("error", "promise", [reason ?? "Unhandled rejection"]);
  };
  target.addEventListener?.("error", onError);
  target.addEventListener?.("unhandledrejection", onRejection);

  return {
    errors: () => withTurns(errorEntries),
    log: () => withTurns(logEntries),
    record,
    dispose() {
      target.console.error = originalError;
      target.console.warn = originalWarn;
      target.removeEventListener?.("error", onError);
      target.removeEventListener?.("unhandledrejection", onRejection);
    },
  };
}

let globalCapture: DiagnosticsCapture | null = null;

/** Installs the process-wide capture once; later calls return the same instance. */
export function installDiagnosticsCapture(): DiagnosticsCapture {
  if (globalCapture) return globalCapture;
  const scope = globalThis as unknown as CaptureTarget & { window?: CaptureTarget };
  globalCapture = createDiagnosticsCapture({
    console: globalThis.console,
    addEventListener: scope.window?.addEventListener?.bind(scope.window),
    removeEventListener: scope.window?.removeEventListener?.bind(scope.window),
  });
  return globalCapture;
}

export function getDiagnosticsCapture(): DiagnosticsCapture | null {
  return globalCapture;
}
