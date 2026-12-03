import "@liveagent/ui/i18n/namespaces/settings";
import { updateCustomSettings } from "@liveagent/app/lib/settings";
import type { SettingsSectionProps } from "@liveagent/app/pages/settings/types";
import { useLocale } from "@liveagent/ui/i18n";
import { SIDEBAR_SHORTCUTS } from "../../lib/settings/sidebarShortcuts";
import { AgentActivationSwitch, SettingsGroup, SettingsRow } from "./shared";

export function SidebarShortcutsSection({ settings, setSettings }: SettingsSectionProps) {
  const { t } = useLocale();
  return (
    <div className="mx-auto w-full max-w-920px">
      <SettingsGroup
        data-settings-anchor="sidebar-shortcuts"
        title={t("settings.sidebarShortcuts")}
      >
        {/* The roles switch only while the backend has roles (the settings carry their revision). */}
        {SIDEBAR_SHORTCUTS.filter(
          ({ id }) => id !== "roles" || settings.rolesRevision !== undefined,
        ).map(({ id, labelKey }) => (
          <SettingsRow
            key={id}
            title={t(labelKey)}
            control={
              <AgentActivationSwitch
                checked={settings.customSettings.sidebarShortcuts[id]}
                testId={`settings-sidebar-shortcut-${id}`}
                title={t("settings.showSidebarShortcut").replace("{name}", t(labelKey))}
                onToggle={() =>
                  setSettings((prev) =>
                    updateCustomSettings(prev, {
                      sidebarShortcuts: {
                        ...prev.customSettings.sidebarShortcuts,
                        [id]: !prev.customSettings.sidebarShortcuts[id],
                      },
                    }),
                  )
                }
              />
            }
          />
        ))}
      </SettingsGroup>
    </div>
  );
}
