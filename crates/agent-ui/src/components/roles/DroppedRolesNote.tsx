// Under a WebUI message whose role mentions the desktop did not take: its own role table (read
// a moment later than the WebUI's, or changed meanwhile) no longer had them enabled, so the
// run named only the others and these tokens read as text.

import "@liveagent/ui/i18n/namespaces/roles";
import { useLocale } from "@liveagent/ui/i18n/LocaleContext";
import { roleDisplayText } from "@liveagent/ui/lib/settings/roles";

export function DroppedRolesNote(props: { roles: readonly { id: string; name: string }[] }) {
  const { t } = useLocale();
  if (props.roles.length === 0) return null;
  const names = props.roles
    .map((role) => `@${roleDisplayText(role.name) || role.id}`)
    .join(t("roles.droppedMentions.separator"));
  return (
    <p
      role="status"
      data-dropped-role-mentions=""
      className="mt-1 text-right text-xs text-muted-foreground"
    >
      {t("roles.droppedMentions").replace("{names}", names)}
    </p>
  );
}
