import { Archive, CircleHelp, HardDrive, Info, Keyboard } from "@liveagent/ui/components/IconSet";
import { SettingsCard, SettingsSection } from "@liveagent/ui/components/settings/SettingsLayout";
import type { SettingsSectionDefinition, UiExtensionSlots } from "@liveagent/ui/contracts/registry";
import type { SettingsSearchExtension } from "@liveagent/ui/lib/settings/settingsSearchIndex";
import {
  DiagnosticsExportRow,
  OnboardingReopenRow,
} from "@liveagent/ui/pages/settings/HelpSettingsRows";
import { isMacOsTauri, MacOsTitleBarSpacer } from "../components/MacOsTitleBarSpacer";
import { AboutSection } from "../pages/settings/AboutSection";
import { BackupSyncSection } from "../pages/settings/BackupSyncSection";
import { DataDirectorySection } from "../pages/settings/DataDirectorySection";
import { GlobalShortcutsSection } from "../pages/settings/GlobalShortcutsSection";
import type { SettingsPageProps } from "../pages/settings/types";
import { desktopSettingsSearch } from "./settingsSearch";

export function createSettingsExtension(props: SettingsPageProps): {
  surface: "desktop";
  iconClassName: string;
  slots: UiExtensionSlots;
  sections: SettingsSectionDefinition<void>[];
  search: SettingsSearchExtension;
} {
  const { settings, setSettings, appUpdate, releaseAnnouncement, reloadSettings } = props;
  return {
    surface: "desktop",
    iconClassName: "size-3.5",
    search: desktopSettingsSearch,
    slots: {
      sidebarLeading: isMacOsTauri() ? (
        <div data-tauri-drag-region className="h-38px shrink-0" />
      ) : null,
      mainLeading: <MacOsTitleBarSpacer />,
    },
    sections: [
      {
        id: "shortcuts",
        groupKey: "settings.groupOther",
        groupOrder: 50,
        order: 10,
        labelKey: "settings.navShortcuts",
        icon: <Keyboard className="size-3.5" />,
        render: () => <GlobalShortcutsSection />,
      },
      {
        id: "backup",
        groupKey: "settings.groupOther",
        groupOrder: 50,
        order: 15,
        labelKey: "settings.navBackup",
        icon: <Archive className="size-3.5" />,
        render: () => (
          <BackupSyncSection
            settings={settings}
            setSettings={setSettings}
            reloadSettings={reloadSettings}
          />
        ),
      },
      {
        id: "data-dir",
        groupKey: "settings.groupOther",
        groupOrder: 50,
        order: 17,
        labelKey: "settings.navDataDir",
        icon: <HardDrive className="size-3.5" />,
        render: () => <DataDirectorySection />,
      },
      {
        // Same page id and label as the WebUI, so "Help and feedback" is one place in both hosts.
        id: "help",
        groupKey: "settings.groupOther",
        groupOrder: 50,
        order: 18,
        labelKey: "settings.aboutHelp",
        icon: <CircleHelp className="size-3.5" />,
        showSaveIndicator: false,
        render: () => (
          <SettingsSection>
            <SettingsCard>
              <OnboardingReopenRow data-settings-anchor="help-onboarding" />
              <DiagnosticsExportRow data-settings-anchor="help-diagnostics" />
            </SettingsCard>
          </SettingsSection>
        ),
      },
      {
        id: "about",
        groupKey: "settings.groupOther",
        groupOrder: 50,
        order: 20,
        labelKey: "settings.navAbout",
        icon: <Info className="size-3.5" />,
        render: () => (
          <AboutSection
            settings={settings}
            setSettings={setSettings}
            appUpdate={appUpdate}
            releaseAnnouncement={releaseAnnouncement}
          />
        ),
      },
    ],
  };
}
