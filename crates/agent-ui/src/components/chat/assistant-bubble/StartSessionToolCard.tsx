// The card of a StartSession call in the parent conversation: the child session's title,
// its role, its state, and a button that opens it. When no child was started (the user declined,
// wanted it done here, or the call failed) the card shows the text the tool returned.

import "@liveagent/ui/i18n/namespaces/childSessions";
import { GitBranch } from "@liveagent/ui/components/IconSet";
import { StartSessionRoleLine } from "@liveagent/ui/components/roles/StartSessionRoleLine";
import { useLocale } from "@liveagent/ui/i18n/index";
import {
  type ToolTraceItem,
  toolResultMessageToText,
} from "@liveagent/ui/lib/chat/assistantBubbleAdapter";
import {
  type ChildSessionStatus,
  useChildSessionCard,
} from "@liveagent/ui/lib/chat/childSessionActivity";
import { parseStartSessionResult } from "@liveagent/ui/lib/chat/startSession";
import { cn } from "@liveagent/ui/lib/shared/utils";

const STATUS_KEYS: Record<ChildSessionStatus | "starting" | "notStarted", string> = {
  starting: "chat.childSessions.card.starting",
  running: "chat.childSessions.card.running",
  awaiting: "chat.childSessions.card.awaiting",
  finished: "chat.childSessions.card.finished",
  interrupted: "chat.childSessions.card.interrupted",
  reported: "chat.childSessions.card.reported",
  notStarted: "chat.childSessions.card.notStarted",
};

export function StartSessionToolCard(props: { item: ToolTraceItem; isRunning: boolean }) {
  const { t } = useLocale();
  const { toolCall, toolResult } = props.item;
  const resultText = toolResult ? toolResultMessageToText(toolResult) : "";
  const started = toolResult && !toolResult.isError ? parseStartSessionResult(resultText) : null;
  const child = useChildSessionCard(started?.sessionId ?? "");
  const argsTitle =
    typeof toolCall.arguments?.title === "string" ? toolCall.arguments.title.trim() : "";
  const title = child.title || started?.title || argsTitle;
  // Only K-brain's word: the result's role or the child's summary, never the model's argument.
  const role = started?.role ?? child.role;
  const state = !toolResult
    ? props.isRunning
      ? "starting"
      : "notStarted"
    : started
      ? child.status
      : "notStarted";
  const open = started ? child.open : undefined;

  return (
    <div
      data-start-session-card=""
      data-start-session-state={state}
      className="my-1 flex min-w-0 flex-col gap-1.5 rounded-xl border border-border/60 bg-surface-subtle/60 px-3 py-2"
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
        <GitBranch aria-hidden="true" className="size-3.5 shrink-0 text-foreground/45" />
        <span className="shrink-0 text-xs text-muted-foreground">
          {t("chat.childSessions.card.label")}
        </span>
        <span className="min-w-0 flex-1 break-words text-sm font-medium text-foreground/85">
          {title}
        </span>
        <span
          className={cn(
            "shrink-0 rounded-full px-2 py-0.5 text-tiny",
            state === "awaiting"
              ? "bg-warning/15 text-warning"
              : state === "running" || state === "starting"
                ? "bg-primary/10 text-primary"
                : state === "interrupted"
                  ? "bg-destructive/10 text-destructive"
                  : state === "reported"
                    ? "bg-success/10 text-success"
                    : "bg-muted text-muted-foreground",
          )}
        >
          {t(STATUS_KEYS[state])}
        </span>
        {open ? (
          <button
            type="button"
            data-start-session-open=""
            onClick={open}
            className="shrink-0 rounded-md px-2 py-0.5 text-xs text-foreground/75 underline-offset-2 transition-colors hover:bg-foreground/[0.05] hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("chat.childSessions.card.open")}
          </button>
        ) : null}
      </div>
      {role ? <StartSessionRoleLine role={role} className="mt-0" /> : null}
      {toolResult && !started && resultText.trim() ? (
        <p
          data-start-session-result=""
          className={cn(
            "whitespace-pre-wrap break-words text-xs",
            toolResult.isError ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {resultText.trim()}
        </p>
      ) : null}
    </div>
  );
}
