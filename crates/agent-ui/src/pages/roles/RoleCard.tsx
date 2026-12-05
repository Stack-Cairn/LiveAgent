// One role on the roles page, drawn as a badge on a lanyard: the strip on top takes the avatar's
// color, then the avatar, the name with its read-only mark, up to three lines of duties (the
// full text on hover and in the form) and the model. Clicking the card edits the role; the
// corner menu edits it too, enables or disables it, starts a conversation with it or deletes it.

import "@liveagent/ui/i18n/namespaces/roles";
import "@liveagent/ui/i18n/namespaces/rolesPage";
import { MoreHorizontal } from "../../components/IconSet";
import { ROLE_ACCENT_CLASSES, RoleAvatar } from "../../components/roles/RoleAvatar";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { useLocale } from "../../i18n/index";
import { roleDisplayText } from "../../lib/settings/roles";
import type { Role } from "../../lib/settings/types";
import { cn } from "../../lib/shared/utils";

export function RoleCard(props: {
  role: Role;
  /** The model's name, or the text for a role that follows the session's model. */
  modelLabel: string;
  /** A change to this role is being saved. */
  saving: boolean;
  /** Why the role cannot start a conversation now; undefined when it can. */
  startBlocked?: string;
  onEdit: () => void;
  onSetEnabled: (enabled: boolean) => void;
  /** Omitted by hosts that cannot start a conversation from here: the item is not shown. */
  onStart?: () => void;
  onDelete: () => void;
}) {
  const { role, modelLabel, saving, startBlocked, onEdit, onSetEnabled, onStart, onDelete } = props;
  const { t } = useLocale();
  const name = roleDisplayText(role.name) || role.id;
  const color = role.avatar?.color ?? "gray";
  return (
    <article
      data-role-card={role.id}
      data-role-enabled={role.enabled ? "true" : "false"}
      data-role-saving={saving ? "true" : undefined}
      className="relative flex min-w-0 flex-col overflow-hidden rounded-2xl border border-border bg-card text-card-foreground shadow-card transition-shadow hover:shadow-popover"
    >
      {/* The lanyard: a strip in the avatar's color and the badge's clip slot under it. */}
      <div
        aria-hidden="true"
        data-role-card-strip={color}
        className={cn("h-2 w-full", ROLE_ACCENT_CLASSES[color], !role.enabled && "opacity-40")}
      />
      <div aria-hidden="true" className="mx-auto mt-2 h-1.5 w-10 rounded-full bg-muted" />
      <button
        type="button"
        onClick={onEdit}
        aria-label={t("rolesPage.edit").replace("{name}", name)}
        className={cn(
          "flex flex-1 flex-col items-center gap-2 rounded-b-2xl px-4 pb-4 pt-4 text-center",
          "outline-hidden focus-visible:ring-2 focus-visible:ring-ring",
          !role.enabled && "opacity-55",
        )}
      >
        <RoleAvatar name={name} avatar={role.avatar} size="lg" title="" />
        <span className="flex max-w-full flex-wrap items-center justify-center gap-1.5">
          <span data-role-card-name="" className="min-w-0 break-words text-sm font-semibold">
            {name}
          </span>
          {role.access === "readonly" ? (
            <Badge
              size="compact"
              variant="muted"
              data-role-card-readonly=""
              title={t("roles.form.readonlyHint")}
            >
              {t("roles.section.readonly")}
            </Badge>
          ) : null}
        </span>
        {role.description ? (
          <span
            data-role-card-description=""
            className="line-clamp-3 max-w-full break-words text-xs leading-relaxed text-muted-foreground"
            title={role.description}
          >
            {role.description}
          </span>
        ) : null}
        <span
          data-role-card-model=""
          className="mt-auto max-w-full break-all pt-1 text-xs text-muted-foreground"
        >
          {modelLabel}
        </span>
      </button>
      <div className="pointer-events-none absolute left-3 top-4 flex flex-col items-start gap-1">
        {!role.enabled ? (
          <Badge size="compact" variant="outline" data-role-card-disabled="">
            {t("rolesPage.disabled")}
          </Badge>
        ) : null}
        {saving ? (
          <Badge size="compact" variant="info" role="status">
            {t("rolesPage.saving")}
          </Badge>
        ) : null}
      </div>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size="icon-sm"
              className="absolute right-2 top-3 rounded-full text-muted-foreground"
            />
          }
          aria-label={t("rolesPage.cardActions").replace("{name}", name)}
          data-role-card-menu=""
        >
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="max-w-72">
          <DropdownMenuItem data-role-card-action="edit" onSelect={onEdit}>
            {t("roles.section.edit")}
          </DropdownMenuItem>
          <DropdownMenuItem
            data-role-card-action="toggle"
            onSelect={() => onSetEnabled(!role.enabled)}
          >
            {role.enabled ? t("roles.section.disable") : t("roles.section.enable")}
          </DropdownMenuItem>
          {onStart ? (
            <DropdownMenuItem
              data-role-card-action="start"
              disabled={Boolean(startBlocked)}
              onSelect={startBlocked ? undefined : onStart}
              className="flex-col items-start gap-0.5"
            >
              <span>{t("rolesPage.start")}</span>
              {startBlocked ? (
                <span className="text-xs text-muted-foreground">{startBlocked}</span>
              ) : null}
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuSeparator />
          <DropdownMenuItem
            data-role-card-action="delete"
            className="text-destructive data-[highlighted]:text-destructive"
            onSelect={onDelete}
          >
            {t("roles.section.delete")}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </article>
  );
}
