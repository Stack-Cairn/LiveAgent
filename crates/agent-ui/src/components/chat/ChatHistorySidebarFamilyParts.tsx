// 侧边栏行上与子会话家族有关的小件：折叠按钮、“开子会话”菜单项、父会话缺失与模型开的标记，
// 按层级算的缩进，以及行 memo 比较的会话字段。HistoryRow 引用它们，行文件本身只做接线。

// Registers the child-session and role texts before a row renders them.
import "@liveagent/ui/i18n/namespaces/childSessions";
import "@liveagent/ui/i18n/namespaces/roles";
import { ChevronRight, CircleHelp, GitBranch, Plus } from "@liveagent/ui/components/IconSet";
import { DropdownMenuItem } from "@liveagent/ui/components/ui/dropdown-menu";
import { useLocale } from "@liveagent/ui/i18n/index";
import { cn } from "@liveagent/ui/lib/shared/utils";
import { sameSessionRole } from "../../lib/settings/roles";
import { type SidebarConversation, sameExternalRun } from "../../lib/sidebar/types";
import { RoleAvatar } from "../roles/RoleAvatar";

/** Indent of one level; the third level adds half of it so titles stay readable at 390px. */
const FAMILY_INDENT_PX = 12;

/** Extra left padding of a row at `depth`: 0, 12px, then 18px. */
export function familyIndentPx(depth: number | undefined): number {
  if (!depth || depth <= 0) return 0;
  return depth === 1 ? FAMILY_INDENT_PX : FAMILY_INDENT_PX * 1.5;
}

/**
 * The leading slot of a row inside a family: the fold button on a parent, an empty slot of the
 * same width on a child so titles of one level line up.
 */
export function FamilyToggleSlot(props: {
  id: string;
  hasChildren: boolean;
  collapsed: boolean;
  disabled?: boolean;
  onToggle?: (id: string) => void;
}) {
  const { id, hasChildren, collapsed, disabled, onToggle } = props;
  const { t } = useLocale();
  if (!hasChildren || !onToggle) {
    return <span aria-hidden="true" className="size-5 shrink-0" />;
  }
  const label = t(collapsed ? "chat.childSessions.expandChildren" : "chat.childSessions.collapse");
  return (
    <button
      type="button"
      data-sidebar-family-toggle=""
      aria-expanded={!collapsed}
      aria-label={label}
      title={label}
      disabled={disabled}
      // The title button next to it selects the row and arms drags; folding must do neither.
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation();
        onToggle(id);
      }}
      className={cn(
        "flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground",
        "outline-hidden transition-colors hover:bg-foreground/[0.06] hover:text-foreground",
        "focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50",
      )}
    >
      <ChevronRight
        aria-hidden="true"
        className={cn("size-3.5 transition-transform duration-200", !collapsed && "rotate-90")}
      />
    </button>
  );
}

/** Marks a child whose parent is not in the list; the reason is in the row title. */
function ParentMissingMark() {
  const { t } = useLocale();
  return (
    <CircleHelp
      role="img"
      aria-label={t("chat.childSessions.parentMissing")}
      data-sidebar-parent-missing=""
      className="size-3.5 shrink-0 text-muted-foreground"
    />
  );
}

/** Marks a child session the model started; the row title names it too. */
function ModelOriginMark() {
  const { t } = useLocale();
  const label = t("chat.childSessions.modelBadge");
  return (
    <GitBranch
      role="img"
      aria-label={label}
      data-sidebar-model-child=""
      className="size-3.5 shrink-0 text-muted-foreground"
    />
  );
}

/**
 * The marks before a row's title: parent not listed, started by the model, and the role's
 * avatar. The role comes from the session's own snapshot, so editing or deleting the role
 * later does not change it.
 */
export function FamilyMarks(props: { item: SidebarConversation; parentMissing?: boolean }) {
  const { role, origin } = props.item;
  return (
    <>
      {props.parentMissing ? <ParentMissingMark /> : null}
      {origin === "model" ? <ModelOriginMark /> : null}
      {role ? <RoleAvatar name={role.name} avatar={role.avatar} size="sm" /> : null}
    </>
  );
}

/** The lines the row's hover text adds for its role and family marks; null when none. */
export function familyRowHints(
  t: (key: string) => string,
  item: SidebarConversation,
  parentMissing: boolean | undefined,
): string | null {
  const role = item.role;
  const hints = [
    role
      ? t(role.access ? "roles.sidebar.readonlyHint" : "roles.sidebar.hint").replace(
          "{name}",
          role.name,
        )
      : null,
    parentMissing ? t("chat.childSessions.parentMissingTitle") : null,
    item.origin === "model" ? t("chat.childSessions.modelBadge") : null,
  ].filter(Boolean);
  return hints.length > 0 ? hints.join("\n") : null;
}

/** The row fields a history row renders; its memo re-renders the row when one changes. */
export function sameRenderedHistoryItem(previous: SidebarConversation, next: SidebarConversation) {
  return (
    previous.id === next.id &&
    previous.title === next.title &&
    previous.providerId === next.providerId &&
    previous.model === next.model &&
    previous.cwd === next.cwd &&
    previous.isPinned === next.isPinned &&
    previous.isShared === next.isShared &&
    previous.forkedFromSessionId === next.forkedFromSessionId &&
    previous.origin === next.origin &&
    sameSessionRole(previous.role, next.role) &&
    sameExternalRun(previous.externalRun, next.externalRun) &&
    previous.isPending === next.isPending
  );
}

/** "Start child session" in the conversation menu. */
export function StartChildMenuItem(props: {
  disabled: boolean;
  onSelect: () => void;
  className: string;
  iconClassName: string;
}) {
  const { t } = useLocale();
  return (
    <DropdownMenuItem
      disabled={props.disabled}
      onSelect={props.onSelect}
      className={props.className}
      data-sidebar-start-child=""
    >
      <Plus className={props.iconClassName} />
      {t("chat.childSessions.start")}
    </DropdownMenuItem>
  );
}
