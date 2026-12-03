// The first message of a child session the model started: the task its parent handed over.
// It is not something the user wrote, so it shows as a block with the parent's title and a
// link back to it instead of a user bubble; the task text is folded when long.

import "@liveagent/ui/i18n/namespaces/childSessions";
import { useState } from "react";
import { useLocale } from "../../i18n/index";
import { useParentConversation } from "../../lib/chat/childSessionActivity";
import { cn } from "../../lib/shared/utils";
import { GitBranch } from "../IconSet";

const FOLD_CHARS = 400;
const FOLD_LINES = 6;

export function DelegatedTaskMessage(props: {
  text: string;
  /** The child conversation; the one shown in the main pane when omitted. */
  conversationId?: string;
  className?: string;
}) {
  const { t } = useLocale();
  const parent = useParentConversation(props.conversationId);
  const [expanded, setExpanded] = useState(false);
  const text = props.text.trim();
  const foldable = text.length > FOLD_CHARS || text.split("\n").length > FOLD_LINES;
  return (
    <div
      data-delegated-task=""
      className={cn(
        "flex w-full min-w-0 max-w-full flex-col gap-1.5 self-stretch rounded-xl border border-border/60 bg-surface-subtle/60 px-3 py-2",
        props.className,
      )}
    >
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <GitBranch aria-hidden="true" className="size-3.5 shrink-0" />
        <span className="shrink-0 font-medium text-foreground/75">
          {t("chat.childSessions.delegated.heading")}
        </span>
        {parent?.title ? (
          <span className="min-w-0 break-words">
            {t("chat.childSessions.delegated.from").replace("{title}", parent.title)}
          </span>
        ) : null}
        {parent?.open ? (
          <button
            type="button"
            data-delegated-open-parent=""
            onClick={parent.open}
            className="shrink-0 rounded-md px-1.5 py-0.5 text-foreground/75 underline underline-offset-2 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
          >
            {t("chat.childSessions.delegated.openParent")}
          </button>
        ) : null}
      </div>
      <p
        className={cn(
          "whitespace-pre-wrap break-words [overflow-wrap:anywhere] text-sm text-foreground/85",
          foldable && !expanded && "line-clamp-6",
        )}
      >
        {text}
      </p>
      {foldable ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((value) => !value)}
          className="self-start text-tiny text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
        >
          {t(expanded ? "chat.childSessions.showLess" : "chat.childSessions.showMore")}
        </button>
      ) : null}
    </div>
  );
}
