import { ChevronDown, LogOut, Server, Settings, User } from "@liveagent/ui/components/IconSet";
import { useNextThemeAction } from "@liveagent/ui/components/ThemeToggleButton";
import { Button } from "@liveagent/ui/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@liveagent/ui/components/ui/dropdown-menu";
import { useLocale } from "@liveagent/ui/i18n/index";
import { cn } from "@liveagent/ui/lib/shared/utils";
import type { ReactNode } from "react";
import { isMobileShell, isStandaloneApp, requestGatewayChange } from "@/lib/mobileShell";
import type { Theme } from "@/lib/settings";

type UserMenuAgentStatus = "online" | "offline" | "reconnecting" | "unknown";

/** "reconnecting" while the Gateway connection is down: the last agent state is stale. */
export function userMenuAgentStatus(
  status: { online?: boolean } | null,
  gatewayDisconnected: boolean,
): UserMenuAgentStatus {
  if (gatewayDisconnected) return "reconnecting";
  if (status === null) return "unknown";
  return status.online ? "online" : "offline";
}

type UserMenuProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  userMenuLabel: string;
  userAvatarLabel: string;
  agentStatus: UserMenuAgentStatus;
  agentSelector?: ReactNode;
  onLogout: () => void;
  /** The header hides these two in the standalone app. */
  theme: Theme;
  onToggleTheme: () => void;
  onOpenSettings: () => void;
};

export function UserMenu(props: UserMenuProps) {
  const {
    open,
    onOpenChange,
    userMenuLabel,
    userAvatarLabel,
    agentStatus,
    agentSelector,
    onLogout,
    theme,
    onToggleTheme,
    onOpenSettings,
  } = props;
  const { t } = useLocale();
  const nextTheme = useNextThemeAction(theme);
  const statusLabel =
    agentStatus === "online"
      ? t("settings.devicesOnlineStatus")
      : agentStatus === "offline"
        ? t("settings.devicesOfflineStatus")
        : agentStatus === "reconnecting"
          ? t("gatewayWeb.connection.reconnecting")
          : t("settings.devicesUnknownStatus");
  const statusDotClass =
    agentStatus === "online"
      ? "bg-success"
      : agentStatus === "offline"
        ? "bg-destructive"
        : "bg-muted-foreground/50";

  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            className={cn(
              "h-8 gap-1 rounded-full border border-border/60 bg-background/70 px-1.5",
              "text-foreground shadow-sm hover:bg-muted/70",
            )}
            title={`${userMenuLabel} · ${statusLabel}`}
          />
        }
      >
        <span
          className={cn(
            "relative flex size-6 items-center justify-center rounded-full bg-gradient-to-br",
            "from-emerald-500/90 to-sky-500/90 text-xs font-semibold text-white",
          )}
        >
          {userAvatarLabel || <User className="size-3.5" />}
          <span
            className={cn(
              "absolute -bottom-1 -right-1 size-3 rounded-full shadow-sm ring-2 ring-background",
              statusDotClass,
            )}
          >
            <span className="sr-only">{statusLabel}</span>
          </span>
        </span>
        <ChevronDown className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent variant="soft" align="end" sideOffset={8}>
        {agentSelector}
        <DropdownMenuSeparator />
        {isStandaloneApp() && (
          <>
            <DropdownMenuItem onSelect={onToggleTheme} className="gap-2">
              <nextTheme.Icon className="size-3.5" />
              {nextTheme.label}
            </DropdownMenuItem>
            <DropdownMenuItem onSelect={() => onOpenSettings()} className="gap-2">
              <Settings className="size-3.5" />
              {t("tooltip.settings")}
            </DropdownMenuItem>
          </>
        )}
        {isMobileShell() && (
          <DropdownMenuItem onSelect={requestGatewayChange} className="gap-2">
            <Server className="size-3.5" />
            {t("gatewayWeb.mobile.changeGateway")}
          </DropdownMenuItem>
        )}
        {!isStandaloneApp() && (
          <DropdownMenuItem
            onSelect={onLogout}
            className="gap-2 text-destructive focus:bg-destructive/10 focus:text-destructive"
          >
            <LogOut className="size-3.5" />
            {t("common.logout")}
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
