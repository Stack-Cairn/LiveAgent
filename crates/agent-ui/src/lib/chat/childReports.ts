// Child session reports (K-brain capability child_reports): which child sessions a background
// message reports on, and which reports the parent's model has not seen yet. Only these refs
// travel to the transcript; the report text stays in the message body. Every host reads them
// through readChildReportRefs, so the wire shape (snake_case from K-brain and the Gateway,
// camelCase on desktop messages) is handled in one place.

export type ChildReportRef = {
  /** The child's backend (K-brain) session ID. */
  sessionId: string;
  title: string;
  /** "completed" | "failed" | "cancelled"; later backends may add values. */
  state: string;
};

/** How a report's run ended; unknown states read as a neutral "ended". */
export type ChildReportOutcome = "completed" | "failed" | "cancelled" | "ended";

// K-brain sends at most 20 per message and keeps at most 256 pending per parent.
const MAX_REFS = 256;
const MAX_TITLE_CHARS = 200;

export function childReportOutcome(state: string): ChildReportOutcome {
  return state === "completed" || state === "failed" || state === "cancelled" ? state : "ended";
}

// Bidi embedding/override/isolate controls (U+202A–U+202E, U+2066–U+2069) could reorder the
// rest of a report row; titles come from the model.
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

function readText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** Valid refs of a `child_reports` / `pending_child_reports` list; undefined when none. */
export function readChildReportRefs(value: unknown): ChildReportRef[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const refs: ChildReportRef[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (refs.length >= MAX_REFS) break;
    if (!item || typeof item !== "object") continue;
    const source = item as Record<string, unknown>;
    const sessionId = readText(source.sessionId ?? source.session_id);
    if (!sessionId || seen.has(sessionId)) continue;
    seen.add(sessionId);
    refs.push({
      sessionId,
      title: readText(source.title).replace(BIDI_CONTROLS, "").trim().slice(0, MAX_TITLE_CHARS),
      state: readText(source.state),
    });
  }
  return refs.length ? refs : undefined;
}

export function sameChildReportRefs(
  left: readonly ChildReportRef[] | undefined,
  right: readonly ChildReportRef[] | undefined,
): boolean {
  if (left === right) return true;
  // Live snapshot entries are unparsed; anything but an array counts as none.
  const a = Array.isArray(left) ? left : [];
  const b = Array.isArray(right) ? right : [];
  return (
    a.length === b.length &&
    a.every((ref, index) => {
      const other = b[index];
      return (
        other?.sessionId === ref?.sessionId &&
        other?.title === ref?.title &&
        other?.state === ref?.state
      );
    })
  );
}
