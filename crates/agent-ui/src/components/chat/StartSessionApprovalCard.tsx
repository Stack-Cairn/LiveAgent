// The suggestion card of a StartSession call: the model wants to hand a task to a child
// session and K-brain asks first. It replaces the approval bar for that item; the answers
// go through the same decision callback (start = approve, do it here = deny with a reason,
// skip = deny).

import "@liveagent/ui/i18n/namespaces/childSessions";
import { GitBranch, Loader2 } from "@liveagent/ui/components/IconSet";
import { StartSessionRoleLine } from "@liveagent/ui/components/roles/StartSessionRoleLine";
import { Button } from "@liveagent/ui/components/ui/button";
import { useLocale } from "@liveagent/ui/i18n/index";
import { cn } from "@liveagent/ui/lib/shared/utils";
import { useEffect, useId, useRef, useState } from "react";
import {
  START_SESSION_DO_HERE_REASON,
  type StartSessionApprovalDetail,
} from "../../lib/chat/startSession";
import type { ToolApprovalAnswerOptions } from "../../lib/chat/toolApprovalArgs";

type Decision = "approve" | "deny";

/** Briefs longer than this (or with more lines) start folded to four lines. */
const BRIEF_FOLD_CHARS = 280;
const BRIEF_FOLD_LINES = 4;

export function StartSessionApprovalCard(props: {
  toolCallId: string;
  source?: React.ReactNode;
  detail: StartSessionApprovalDetail;
  /** How many approvals wait in this conversation, this one included. */
  pendingCount: number;
  onDecide: (
    toolCallId: string,
    decision: Decision,
    options?: ToolApprovalAnswerOptions,
  ) => Promise<{ ok: boolean; message?: string }>;
}) {
  const { toolCallId, detail, pendingCount, onDecide } = props;
  const { t } = useLocale();
  const titleId = useId();
  const panelRef = useRef<HTMLElement | null>(null);
  const [submitting, setSubmitting] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState(false);
  const foldable =
    detail.brief.length > BRIEF_FOLD_CHARS || detail.brief.split("\n").length > BRIEF_FOLD_LINES;

  // A new suggestion resets the card and takes focus.
  useEffect(() => {
    if (!toolCallId) return;
    setError("");
    setExpanded(false);
    const active = document.activeElement as HTMLElement | null;
    // Same rule as the approval bar: never take the caret from someone typing.
    if (active?.closest("[data-composer-draft]")) return;
    const editable =
      active !== null &&
      (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.isContentEditable);
    if (editable && active.getClientRects().length > 0) return;
    panelRef.current?.focus({ preventScroll: true });
  }, [toolCallId]);

  const decide = async (
    action: string,
    decision: Decision,
    options?: ToolApprovalAnswerOptions,
  ) => {
    if (submitting) return;
    setSubmitting(action);
    setError("");
    try {
      const outcome = await onDecide(toolCallId, decision, options);
      if (!outcome.ok) setError(outcome.message || t("chat.toolApproval.failed"));
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : t("chat.toolApproval.failed"));
    } finally {
      setSubmitting(null);
    }
  };
  const start = () => void decide("start", "approve");
  const doHere = () => void decide("doHere", "deny", { reason: START_SESSION_DO_HERE_REASON });
  const decline = () => void decide("decline", "deny");

  const button = (action: string, label: string, onClick: () => void, primary = false) => (
    <Button
      key={action}
      variant={primary ? "default" : "outline"}
      size="sm"
      disabled={submitting !== null}
      aria-busy={submitting === action}
      data-start-session-action={action}
      onClick={onClick}
      className="h-8 w-full px-3 text-xs @min-[28rem]:h-7 @min-[28rem]:w-auto"
    >
      {submitting === action ? <Loader2 className="size-3.5 animate-spin" /> : null}
      {label}
    </Button>
  );

  return (
    <section
      ref={panelRef}
      tabIndex={-1}
      role="alertdialog"
      aria-labelledby={titleId}
      data-testid="start-session-approval"
      onKeyDown={(event) => {
        if (
          event.defaultPrevented ||
          event.nativeEvent.isComposing ||
          event.repeat ||
          event.altKey ||
          event.ctrlKey ||
          event.metaKey ||
          event.shiftKey ||
          submitting
        ) {
          return;
        }
        const target = event.target as Element | null;
        if (event.key !== "Escape" && target?.closest("button")) return;
        const handlers: Record<string, () => void> = {
          Enter: start,
          "1": start,
          "2": doHere,
          "3": decline,
          Escape: decline,
        };
        const handle = handlers[event.key];
        if (!handle) return;
        event.preventDefault();
        event.stopPropagation();
        handle();
      }}
      className={cn(
        "@container relative flex w-full flex-col",
        "rounded-3xl border border-glass-border/80 bg-glass/95 shadow-ui-toolapprovalbar-18 outline-none backdrop-blur-2xl backdrop-saturate-[165%]",
        "dark:shadow-ui-toolapprovalbar-19",
      )}
    >
      {props.source}
      <div className="min-h-0 flex-auto px-4 pt-3">
        <div className="flex min-w-0 items-center gap-2 text-muted-foreground">
          <GitBranch className="size-3.5 shrink-0" />
          <span className="min-w-0 flex-1 break-words text-xs leading-snug">
            {t("chat.childSessions.suggest.heading")}
          </span>
          {pendingCount > 1 ? (
            <span className="shrink-0 text-tiny tabular-nums text-muted-foreground/65">
              {`1 / ${pendingCount}`}
            </span>
          ) : null}
        </div>
        <p
          id={titleId}
          className="mt-2 break-words text-sm font-medium leading-1p5 text-foreground/92"
        >
          {detail.title}
        </p>
        {detail.role ? <StartSessionRoleLine role={detail.role} /> : null}
        {detail.reason ? (
          <p
            data-start-session-reason=""
            className="mt-1 break-words text-xs text-muted-foreground"
          >
            {t("chat.childSessions.suggest.reason").replace("{reason}", detail.reason)}
          </p>
        ) : null}
        {detail.brief ? (
          <div className="mt-2">
            <p className="text-tiny text-muted-foreground">
              {t("chat.childSessions.suggest.brief")}
            </p>
            <p
              data-start-session-brief=""
              className={cn(
                "mt-0.5 max-h-60 overflow-auto whitespace-pre-wrap break-words text-xs leading-1p45 text-foreground/85",
                foldable && !expanded && "line-clamp-4",
              )}
            >
              {detail.brief}
            </p>
            {foldable ? (
              <button
                type="button"
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
                className="mt-1 text-tiny text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                {t(expanded ? "chat.childSessions.showLess" : "chat.childSessions.showMore")}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex shrink-0 flex-col gap-1.5 px-3 pt-2 pb-2 @min-[28rem]:flex-row @min-[28rem]:flex-wrap @min-[28rem]:items-center @min-[28rem]:justify-end">
        {error ? (
          <span
            role="alert"
            className="min-w-0 break-words text-tiny text-destructive @min-[28rem]:mr-auto @min-[28rem]:flex-1"
          >
            {error}
          </span>
        ) : null}
        {button("start", t("chat.childSessions.suggest.start"), start, true)}
        {button("doHere", t("chat.childSessions.suggest.doHere"), doHere)}
        {button("decline", t("chat.childSessions.suggest.decline"), decline)}
      </div>
    </section>
  );
}
