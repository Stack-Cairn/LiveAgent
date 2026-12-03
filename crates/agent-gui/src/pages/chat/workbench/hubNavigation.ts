// Moving between the chat and the hub pages in the desktop workbench: the sidebar, the command
// palette and the back / forward history open a hub the same way (the composer draft is kept and
// the right dock closes), and the roles page starts a conversation with a role.
import type { ApplicationViewId } from "@liveagent/ui/application/ApplicationView";
import { startConversationWithRole } from "@liveagent/ui/lib/roles/startWithRole";
import type { SidebarShortcutId } from "@liveagent/ui/lib/settings/sidebarShortcuts";

export function createHubNavigation(host: {
  cacheComposerDraft: () => void;
  setRightDockOpen: (open: boolean) => void;
  setActiveView: (view: ApplicationViewId) => void;
  /** Opens a new draft conversation and returns its ID. */
  startConversation: () => string;
  focusComposer: () => void;
}) {
  const openView = (view: Exclude<ApplicationViewId, "chat">) => {
    host.cacheComposerDraft();
    host.setRightDockOpen(false);
    host.setActiveView(view);
  };
  return {
    openView,
    openResource: (resource: SidebarShortcutId) => openView(`${resource}-hub`),
    startWithRole: (roleId: string) => {
      startConversationWithRole(roleId, {
        showChat: () => host.setActiveView("chat"),
        startConversation: host.startConversation,
        focusComposer: host.focusComposer,
      });
    },
  };
}
