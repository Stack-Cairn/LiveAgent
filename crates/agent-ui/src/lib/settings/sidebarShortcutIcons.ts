// The icon of each hub entry; the sidebar and the command palette show the same one. Imported
// through the package alias, as the sidebar imports its icons.
import {
  Blend,
  Brain,
  Cable,
  CalendarDays,
  Clock3,
  IdCard,
  ImageIcon,
} from "@liveagent/ui/components/IconSet";
import type { SidebarShortcutId } from "./sidebarShortcuts";

export const SIDEBAR_SHORTCUT_ICONS: Record<SidebarShortcutId, typeof Blend> = {
  roles: IdCard,
  skills: Blend,
  mcp: Cable,
  cron: Clock3,
  planning: CalendarDays,
  "image-studio": ImageIcon,
  memory: Brain,
};
