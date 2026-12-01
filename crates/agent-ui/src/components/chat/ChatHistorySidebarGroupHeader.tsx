import { ChevronRight, MoreHorizontal, SquarePen, Trash2 } from "@liveagent/ui/components/IconSet";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@liveagent/ui/components/ui/dropdown-menu";
import { Input } from "@liveagent/ui/components/ui/input";
import { useLocale } from "@liveagent/ui/i18n/index";
import { cn } from "@liveagent/ui/lib/shared/utils";
import { useEffect, useRef } from "react";
import type { WorkspaceProjectGroup } from "../../lib/workspaceProjectTypes";
import { HISTORY_RENAME_INPUT_CLASS } from "./ChatHistorySidebarStyles";

// 项目分组标题行：折叠切换、成员计数、重命名与删除。
export function ProjectGroupHeader(props: {
  group: WorkspaceProjectGroup;
  memberCount: number;
  isRenaming: boolean;
  renameDraft: string;
  onRenameDraftChange: (value: string) => void;
  onCommitRename: () => void;
  onCancelRename: () => void;
  onToggleCollapsed: () => void;
  onStartRename: () => void;
  onDelete: () => void;
}) {
  const {
    group,
    memberCount,
    isRenaming,
    renameDraft,
    onRenameDraftChange,
    onCommitRename,
    onCancelRename,
    onToggleCollapsed,
    onStartRename,
    onDelete,
  } = props;
  const { t } = useLocale();
  const renameInputRef = useRef<HTMLInputElement | null>(null);
  // Opening an inline input from a menu must not restore focus to the trigger:
  // "Rename" unmounts this menu in the commit that mounts the input, and the
  // trigger takes focus back before the input's ref attaches, so the blur
  // committed the untouched name. finalFocus consumes the one-shot flag and the
  // effect below owns focus placement.
  const suppressMenuReturnFocusRef = useRef(false);
  const skipNextBlurCommitRef = useRef(false);

  useEffect(() => {
    if (!isRenaming) return;
    skipNextBlurCommitRef.current = false;
    renameInputRef.current?.focus();
    renameInputRef.current?.select();
  }, [isRenaming]);

  if (isRenaming) {
    return (
      // Same geometry as the non-renaming header below, chevron included, so
      // the name stays put when the row flips into and out of edit mode.
      <div className="flex sidebar-list-row items-center rounded-lg pl-1">
        <div className="flex sidebar-list-row min-w-0 flex-1 items-center gap-2 px-2">
          <span className="flex size-4 shrink-0 items-center justify-center">
            <ChevronRight
              aria-hidden="true"
              className={cn(
                "size-3.5 text-muted-foreground transition-transform duration-200",
                group.collapsed ? "" : "rotate-90",
              )}
            />
          </span>
          <Input
            ref={renameInputRef}
            value={renameDraft}
            onChange={(event) => onRenameDraftChange(event.currentTarget.value)}
            onBlur={() => {
              if (skipNextBlurCommitRef.current) {
                skipNextBlurCommitRef.current = false;
                return;
              }
              onCommitRename();
            }}
            onKeyDown={(event) => {
              if (event.key === "Enter") {
                event.preventDefault();
                skipNextBlurCommitRef.current = true;
                onCommitRename();
              } else if (event.key === "Escape") {
                event.preventDefault();
                skipNextBlurCommitRef.current = true;
                onCancelRename();
              }
            }}
            className={HISTORY_RENAME_INPUT_CLASS}
          />
        </div>
      </div>
    );
  }

  return (
    <div className="group/project-group flex sidebar-list-row items-center rounded-lg pl-1 transition-colors hover:bg-settings-tile-hover">
      <button
        type="button"
        className={cn(
          "flex sidebar-list-row min-w-0 flex-1 items-center gap-2 rounded-md px-2",
          "text-left outline-hidden transition-colors",
          "hover:text-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
        )}
        onClick={onToggleCollapsed}
        title={t("chat.workspaceGroupToggle")}
      >
        {/* 14px chevron in a 16px slot: the slot has to match ProjectRow's
            folder icon so group names and workspace names share a left edge. */}
        <span className="flex size-4 shrink-0 items-center justify-center">
          <ChevronRight
            aria-hidden="true"
            className={cn(
              "size-3.5 text-muted-foreground transition-transform duration-200",
              group.collapsed ? "" : "rotate-90",
            )}
          />
        </span>
        <span className="min-w-0 flex-1 truncate text-sm font-semibold leading-5">
          {group.name}
        </span>
        <span className="shrink-0 rounded-full bg-muted px-1.5 py-px text-tiny leading-4 text-muted-foreground">
          {memberCount}
        </span>
      </button>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              className={cn(
                "flex size-7 shrink-0 items-center justify-center rounded-lg text-muted-foreground transition-colors",
                "hover:bg-foreground/[0.06] hover:text-foreground",
              )}
            />
          }
          aria-label={t("chat.workspaceGroupActions")}
          title={t("chat.workspaceGroupActions")}
        >
          <MoreHorizontal className="size-3.5" />
        </DropdownMenuTrigger>
        <DropdownMenuContent
          variant="soft"
          className="min-w-40"
          finalFocus={() => {
            if (suppressMenuReturnFocusRef.current) {
              suppressMenuReturnFocusRef.current = false;
              return false;
            }
            return true;
          }}
        >
          <DropdownMenuItem
            onSelect={() => {
              suppressMenuReturnFocusRef.current = true;
              onStartRename();
            }}
            className="gap-2"
          >
            <SquarePen className="size-3.5" />
            <span>{t("chat.workspaceGroupRename")}</span>
          </DropdownMenuItem>
          <DropdownMenuItem
            onSelect={onDelete}
            className="gap-2 text-destructive focus:bg-destructive/10 focus:text-destructive"
          >
            <Trash2 className="size-3.5" />
            <span>{t("chat.workspaceGroupDelete")}</span>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
