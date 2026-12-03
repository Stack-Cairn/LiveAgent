// The role on a StartSession suggestion card and child session card: avatar, name, and the
// read-only mark. It shows only what K-brain sent (the request's detail, the tool result or the
// child's summary), never a role guessed from the model's arguments. Long names wrap.

import "@liveagent/ui/i18n/namespaces/roles";
import { useLocale } from "@liveagent/ui/i18n/index";
import type { SessionRole } from "../../lib/settings/roles";
import { cn } from "../../lib/shared/utils";
import { RoleAvatar } from "./RoleAvatar";

export function StartSessionRoleLine(props: { role: SessionRole; className?: string }) {
  const { t } = useLocale();
  const { role } = props;
  return (
    <p
      data-start-session-role={role.id}
      className={cn("mt-1.5 flex min-w-0 items-center gap-1.5 text-xs", props.className)}
    >
      <span className="shrink-0 text-muted-foreground">{t("roles.card.role")}</span>
      <RoleAvatar name={role.name} avatar={role.avatar} size="sm" title="" />
      <span className="min-w-0 break-words font-medium text-foreground/85">{role.name}</span>
      {role.access === "readonly" ? (
        <span className="shrink-0 rounded bg-muted/60 px-1 py-px text-tiny text-muted-foreground">
          {t("roles.composer.readonly")}
        </span>
      ) : null}
    </p>
  );
}
