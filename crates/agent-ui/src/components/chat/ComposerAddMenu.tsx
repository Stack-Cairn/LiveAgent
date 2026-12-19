import {
  FolderOpen,
  Lightbulb,
  Loader2,
  Paperclip,
  Plus,
  WandSparkles,
} from "@liveagent/ui/components/IconSet";
import { Button } from "@liveagent/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@liveagent/ui/components/ui/dropdown-menu";
import { ShortcutTooltip } from "@liveagent/ui/components/ui/shortcut-tooltip";
import { SwitchIndicator } from "@liveagent/ui/components/ui/switch";
import { useLocale } from "@liveagent/ui/i18n/index";
import { cn } from "@liveagent/ui/lib/shared/utils";
import type { ReactNode } from "react";

/** What the composer's "+" offers. */
export type ComposerAddActions = {
  uploadDisabled: boolean;
  onPickFiles: () => void;
  onPickFolder: () => void;
  /** Agent mode only. */
  planMode?: { enabled: boolean; disabled: boolean; onToggle: () => void };
};

type AddButtonState = {
  /** Attachments waiting in the composer. */
  pendingCount: number;
  uploading: boolean;
};

function addButtonClass(pendingCount: number) {
  return cn(
    "composer-toolbar-action relative inline-flex size-8 shrink-0 items-center justify-center",
    "rounded-full outline-hidden transition-colors",
    "hover:bg-muted/60 focus-visible:bg-muted/60 data-[popup-open]:bg-muted/60",
    "disabled:pointer-events-none disabled:opacity-40",
    pendingCount > 0 ? "text-info hover:text-info" : "text-muted-foreground hover:text-foreground",
  );
}

function AddButtonContent({
  pendingCount,
  uploading,
  open = false,
}: AddButtonState & { open?: boolean }) {
  return (
    <>
      {uploading ? (
        <Loader2 className="size-4 animate-spin" />
      ) : (
        <Plus className={cn("size-4 transition-transform", open && "rotate-45")} />
      )}
      {pendingCount > 0 ? (
        <span
          aria-hidden
          className={cn(
            "absolute -right-0.5 -top-0.5 flex h-15px min-w-15px items-center justify-center",
            "rounded-full bg-info px-3px",
            "text-tiny font-semibold leading-none text-info-foreground shadow-ui-chatcomposerbar-41",
            "dark:shadow-ui-chatcomposerbar-42",
          )}
        >
          {pendingCount}
        </span>
      ) : null}
    </>
  );
}

export function ComposerAddMenu(
  props: AddButtonState & { actions: ComposerAddActions; tooltip: string; disabled: boolean },
) {
  const { actions, tooltip, disabled, pendingCount, uploading } = props;
  const { planMode, uploadDisabled } = actions;
  const { t } = useLocale();
  return (
    <DropdownMenu>
      <ShortcutTooltip label={tooltip} triggerDisabled={disabled}>
        <DropdownMenuTrigger
          render={
            <button
              type="button"
              disabled={disabled}
              aria-label={tooltip}
              className={addButtonClass(pendingCount)}
            />
          }
        >
          <AddButtonContent pendingCount={pendingCount} uploading={uploading} />
        </DropdownMenuTrigger>
      </ShortcutTooltip>
      <DropdownMenuContent
        variant="soft"
        className="flex w-60 flex-col overflow-hidden"
        side="top"
        align="start"
      >
        <DropdownMenuLabel>{t("chat.upload.addSection")}</DropdownMenuLabel>
        <DropdownMenuItem
          onSelect={actions.onPickFiles}
          disabled={uploadDisabled}
          className="gap-2"
        >
          <Paperclip className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="font-medium leading-5">{t("chat.upload.files")}</span>
        </DropdownMenuItem>
        <DropdownMenuItem
          onSelect={actions.onPickFolder}
          disabled={uploadDisabled}
          className="gap-2"
        >
          <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="font-medium leading-5">{t("chat.upload.folder")}</span>
        </DropdownMenuItem>
        {planMode ? (
          // 计划模式开关行:整行即开关,右侧迷你 switch 呈现状态。
          // closeOnClick=false 让切换就地生效——开关动画可见,菜单
          // 不弹跳;行为说明降为 hover 提示,不再挤占行内小字。
          <DropdownMenuItem
            closeOnClick={false}
            role="menuitemcheckbox"
            aria-checked={planMode.enabled}
            title={t("chat.runtime.planModeHint")}
            onSelect={planMode.onToggle}
            className="gap-2"
          >
            <Lightbulb
              className={cn(
                "size-3.5 shrink-0 transition-colors",
                planMode.enabled ? "text-info" : "text-muted-foreground",
              )}
            />
            <span className="min-w-0 flex-1 truncate font-medium leading-5">
              {t("chat.runtime.planModeTitle")}
            </span>
            <SwitchIndicator className="ml-auto" checked={planMode.enabled} />
          </DropdownMenuItem>
        ) : null}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/**
 * The phone layout's "+": it unfolds the control deck inside the card. Not a
 * menu, because the controls in the deck are menus themselves.
 */
export function ComposerPanelToggle(
  props: AddButtonState & { open: boolean; panelId: string; onToggle: () => void },
) {
  const { open, panelId, onToggle, pendingCount, uploading } = props;
  const { t } = useLocale();
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-label={t("chat.upload.addSection")}
      aria-expanded={open}
      aria-controls={panelId}
      data-testid="composer-more-controls"
      className={addButtonClass(pendingCount)}
    >
      <AddButtonContent pendingCount={pendingCount} uploading={uploading} open={open} />
    </button>
  );
}

/** The controls in the panel: full-width rows with their labels, also on a narrow card. */
export const COMPOSER_PANEL_CLASS = cn(
  "[&_.composer-model-trigger]:h-10! [&_.composer-model-trigger]:w-full! [&_.composer-model-trigger]:max-w-none!",
  "[&_.composer-model-trigger]:justify-start! [&_.composer-model-trigger]:gap-2! [&_.composer-model-trigger]:rounded-xl! [&_.composer-model-trigger]:px-3!",
  "[&_.composer-model-trigger>.truncate]:block! [&_.composer-model-trigger>svg:last-child]:ml-auto [&_.composer-model-trigger>svg:last-child]:block!",
);

function PanelAction(props: {
  icon: ReactNode;
  label: string;
  disabled?: boolean;
  /** Set for switches. */
  pressed?: boolean;
  onClick: () => void;
}) {
  return (
    <Button
      variant="ghost"
      disabled={props.disabled}
      aria-pressed={props.pressed}
      onClick={props.onClick}
      className={cn(
        "h-10 w-full min-w-0 justify-start gap-2 rounded-xl px-3 text-xs font-medium",
        props.pressed && "bg-info/10 text-info",
      )}
    >
      {props.icon}
      <span className="min-w-0 truncate">{props.label}</span>
    </Button>
  );
}

export function ComposerPanelActions(props: {
  actions: ComposerAddActions;
  clarify?: { disabled: boolean; onSelect: () => void };
  onClose: () => void;
}) {
  const { actions, clarify, onClose } = props;
  const { planMode, uploadDisabled } = actions;
  const { t } = useLocale();
  const closeAnd = (action: () => void) => () => {
    onClose();
    action();
  };
  return (
    <>
      <PanelAction
        icon={<Paperclip className="size-4 shrink-0 text-muted-foreground" />}
        label={t("chat.upload.files")}
        disabled={uploadDisabled}
        onClick={closeAnd(actions.onPickFiles)}
      />
      <PanelAction
        icon={<FolderOpen className="size-4 shrink-0 text-muted-foreground" />}
        label={t("chat.upload.folder")}
        disabled={uploadDisabled}
        onClick={closeAnd(actions.onPickFolder)}
      />
      {planMode ? (
        <PanelAction
          icon={<Lightbulb className="size-4 shrink-0" />}
          label={t("chat.runtime.planModeTitle")}
          disabled={planMode.disabled}
          pressed={planMode.enabled}
          onClick={planMode.onToggle}
        />
      ) : null}
      {clarify ? (
        <PanelAction
          icon={<WandSparkles className="size-4 shrink-0" />}
          label={t("chat.clarify.title")}
          disabled={clarify.disabled}
          onClick={closeAnd(clarify.onSelect)}
        />
      ) : null}
    </>
  );
}
