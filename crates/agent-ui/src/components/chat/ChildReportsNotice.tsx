// The background message K-brain writes into a parent conversation when child sessions report
// back (K-brain child_reports): one line per child with its title, how its run ended and a
// button that opens it. Shown only for messages that carry the backend's child_reports refs;
// the report text itself stays folded.

import "@liveagent/ui/i18n/namespaces/childSessions";
import { useState } from "react";
import { useLocale } from "../../i18n/index";
import {
  type ChildReportOutcome,
  type ChildReportRef,
  childReportOutcome,
} from "../../lib/chat/childReports";
import { useChildSessionCard } from "../../lib/chat/childSessionActivity";
import { cn } from "../../lib/shared/utils";
import { ChevronRight, GitBranch } from "../IconSet";

const OUTCOME_CLASS: Record<ChildReportOutcome, string> = {
  completed: "bg-success/10 text-success",
  failed: "bg-destructive/10 text-destructive",
  cancelled: "bg-warning/15 text-warning",
  ended: "bg-muted text-muted-foreground",
};

function ChildReportRow(props: { report: ChildReportRef }) {
  const { t } = useLocale();
  const child = useChildSessionCard(props.report.sessionId);
  const outcome = childReportOutcome(props.report.state);
  const title = child.title || props.report.title || t("chat.childSessions.reports.untitled");
  return (
    <li
      data-child-report={props.report.sessionId}
      data-child-report-state={outcome}
      className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1"
    >
      <span className="min-w-0 flex-1 break-words text-sm text-foreground/85">{title}</span>
      <span className={cn("shrink-0 rounded-full px-2 py-0.5 text-tiny", OUTCOME_CLASS[outcome])}>
        {t(`chat.childSessions.reports.state.${outcome}`)}
      </span>
      {child.open ? (
        <button
          type="button"
          data-child-report-open=""
          onClick={child.open}
          className="shrink-0 rounded-md px-2 py-0.5 text-xs text-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {t("chat.childSessions.card.open")}
        </button>
      ) : (
        <span data-child-report-missing="" className="shrink-0 text-tiny text-muted-foreground">
          {t("chat.childSessions.reports.missing")}
        </span>
      )}
    </li>
  );
}

/** One line per reported child session; past `collapseAfter` the rest fold behind "N more". */
export function ChildReportRows(props: {
  reports: readonly ChildReportRef[];
  collapseAfter?: number;
}) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const limit = props.collapseAfter;
  const folded = limit !== undefined && props.reports.length > limit;
  const shown = folded && !expanded ? props.reports.slice(0, limit) : props.reports;
  return (
    <ul className="flex min-w-0 flex-col gap-1">
      {shown.map((report) => (
        <ChildReportRow key={report.sessionId} report={report} />
      ))}
      {folded ? (
        <li>
          <button
            type="button"
            data-child-reports-more=""
            aria-expanded={expanded}
            onClick={() => setExpanded((value) => !value)}
            className="rounded-md px-1 py-0.5 text-xs text-foreground/75 transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {expanded
              ? t("chat.childSessions.reports.fewer")
              : t("chat.childSessions.reports.more").replace(
                  "{count}",
                  String(props.reports.length - shown.length),
                )}
          </button>
        </li>
      ) : null}
    </ul>
  );
}

export function ChildReportsNotice(props: {
  text: string;
  reports: readonly ChildReportRef[];
  className?: string;
}) {
  const { t } = useLocale();
  const [expanded, setExpanded] = useState(false);
  const text = props.text.trim();
  return (
    <div
      data-background-notice=""
      data-child-reports-notice=""
      className={cn(
        "flex w-full min-w-0 max-w-full flex-col gap-1.5 self-stretch rounded-xl border border-border/60 bg-surface-subtle/60 px-3 py-2",
        props.className,
      )}
    >
      <div className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
        <GitBranch aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="font-medium text-foreground/75">
          {t("chat.childSessions.reports.heading")}
        </span>
      </div>
      <ChildReportRows reports={props.reports} />
      {text ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="inline-flex items-center gap-1 self-start text-tiny text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {t(
            expanded
              ? "chat.childSessions.reports.hideText"
              : "chat.childSessions.reports.showText",
          )}
          <ChevronRight
            aria-hidden="true"
            className={cn("size-3 shrink-0 transition-transform", expanded && "rotate-90")}
          />
        </button>
      ) : null}
      {expanded && text ? (
        <pre className="max-h-64 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border/60 bg-muted/50 px-2.5 py-1.5 font-mono text-xs text-muted-foreground">
          {text}
        </pre>
      ) : null}
    </div>
  );
}
