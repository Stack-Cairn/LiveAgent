// The end of a parent conversation: child session reports K-brain holds for it that its model
// has not seen yet (summary pending_child_reports), and a line while K-brain holds them for the
// user's next message (child_reports_held). Both come from the conversation's own summary, so
// a split pane shows its own conversation's reports.

import "@liveagent/ui/i18n/namespaces/childSessions";
import { useLocale } from "../../i18n/index";
import { usePendingChildReports } from "../../lib/chat/childSessionActivity";
import { cn } from "../../lib/shared/utils";
import { Activity } from "../IconSet";
import { ChildReportRows } from "./ChildReportsNotice";

// K-brain keeps up to 256; past this many the panel folds the rest.
const SHOWN_REPORTS = 5;

export function PendingChildReports(props: { conversationId: string; className?: string }) {
  const { t } = useLocale();
  const { reports, held, running } = usePendingChildReports(props.conversationId);
  if (!reports.length && !held) return null;
  return (
    <div
      data-pending-child-reports=""
      className={cn(
        "flex w-full min-w-0 flex-col gap-1.5 rounded-xl border border-dashed border-border/70 px-3 py-2 text-xs text-muted-foreground",
        props.className,
      )}
    >
      {reports.length ? (
        <>
          <div className="flex min-w-0 items-center gap-1.5">
            <Activity aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="break-words font-medium text-foreground/75">
              {t("chat.childSessions.reports.pendingHeading")}
            </span>
          </div>
          <ChildReportRows reports={reports} collapseAfter={SHOWN_REPORTS} />
          <p className="break-words">
            {/* A running turn takes them at a tool boundary; otherwise the next message does. */}
            {t(
              running
                ? "chat.childSessions.reports.duringRun"
                : "chat.childSessions.reports.nextMessage",
            )}
          </p>
        </>
      ) : null}
      {held ? (
        <p data-child-reports-held="" className="break-words text-warning">
          {t("chat.childSessions.reports.held")}
        </p>
      ) : null}
    </div>
  );
}
