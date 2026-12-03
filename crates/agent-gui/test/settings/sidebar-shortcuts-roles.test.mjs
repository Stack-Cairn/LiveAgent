// The "Roles" hub entry: its switch is normalized like the other hub entries, and it is visible
// (sidebar, command palette, back / forward history) only while the backend has roles, which
// every host learns from the settings' rolesRevision. The last test walks every place the
// "planning" hub is wired into and checks "roles" is wired there too.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const iconProxy = () =>
  new Proxy({}, { get: (_target, name) => (name === "__esModule" ? false : () => null) });
const loader = createTsModuleLoader({
  mocks: {
    "../../components/IconSet": iconProxy(),
    "@liveagent/ui/components/IconSet": iconProxy(),
  },
});
const shortcuts = loader.loadModule("@liveagent/ui/lib/settings/sidebarShortcuts.ts");
const { SIDEBAR_SHORTCUT_ICONS } = loader.loadModule(
  "@liveagent/ui/lib/settings/sidebarShortcutIcons.ts",
);
const palette = loader.loadModule("@liveagent/ui/lib/chat/commandPaletteActions.ts");
const nav = loader.loadModule("@liveagent/ui/lib/navigation/navigationHistory.ts");
const searchIndex = loader.loadModule("@liveagent/ui/lib/settings/settingsSearchIndex.ts");
const settingsModule = loader.loadModule("src/lib/settings/index.ts");

const repo = (relative) =>
  readFileSync(fileURLToPath(new URL(`../../../../${relative}`, import.meta.url)), "utf8");

test("the roles switch is on by default and keeps an explicit off", () => {
  assert.equal(shortcuts.normalizeSidebarShortcuts(undefined).roles, true);
  assert.equal(shortcuts.normalizeSidebarShortcuts({ roles: false }).roles, false);
  assert.equal(shortcuts.normalizeSidebarShortcuts({ roles: "false" }).roles, true);
  const normalized = settingsModule.normalizeSettings({});
  assert.equal(normalized.customSettings.sidebarShortcuts.roles, true);
  assert.deepEqual(
    shortcuts.SIDEBAR_SHORTCUTS.map((entry) => entry.id).slice(0, 2),
    ["roles", "skills"],
    "the entry sits before skills",
  );
  assert.equal(
    shortcuts.SIDEBAR_SHORTCUTS.find((entry) => entry.id === "roles").labelKey,
    "settings.navRoles",
  );
});

test("without the backend's roles (no rolesRevision) the entry is hidden everywhere", () => {
  const settings = settingsModule.normalizeSettings({});
  assert.equal(settings.rolesRevision, undefined);
  const visible = shortcuts.visibleSidebarShortcuts(settings);
  assert.equal(visible.roles, false);
  assert.equal(visible.planning, true, "other entries are untouched");
  assert.equal(shortcuts.visibleSidebarShortcuts(undefined).roles, false, "unknown host: hidden");

  const actions = palette.buildCommandPaletteActions({
    t: (key) => key,
    isMac: false,
    resourceHubs: { visible, onOpen: () => {} },
  });
  assert.ok(!actions.some((action) => action.id === "hub:roles"));
  assert.equal(
    nav.isWorkbenchNavigationLocationOpenable("view:roles-hub", {
      hasConversation: () => false,
      visibleHubs: visible,
    }),
    false,
    "history skips the page once roles are gone",
  );
});

test("with roles the entry is visible, follows its switch and opens from the palette", () => {
  const settings = settingsModule.normalizeSettings({ rolesRevision: 3 });
  assert.equal(shortcuts.visibleSidebarShortcuts(settings).roles, true);
  assert.equal(
    shortcuts.visibleSidebarShortcuts(settings),
    shortcuts.visibleSidebarShortcuts({ ...settings }),
    "the same object for the same input (the sidebar is memoized)",
  );
  const hidden = settingsModule.normalizeSettings({
    rolesRevision: 3,
    customSettings: { sidebarShortcuts: { roles: false } },
  });
  assert.equal(shortcuts.visibleSidebarShortcuts(hidden).roles, false);

  const opened = [];
  const actions = palette.buildCommandPaletteActions({
    t: (key) => key,
    isMac: false,
    resourceHubs: {
      visible: shortcuts.visibleSidebarShortcuts(settings),
      onOpen: (id) => opened.push(id),
    },
  });
  const hubs = actions.filter((action) => action.id.startsWith("hub:")).map((action) => action.id);
  assert.deepEqual(hubs, shortcuts.SIDEBAR_SHORTCUTS.map((entry) => `hub:${entry.id}`));
  const roles = actions.find((action) => action.id === "hub:roles");
  assert.equal(roles.label, "settings.navRoles");
  assert.ok(roles.keywords.includes("roles"));
  roles.run();
  assert.deepEqual(opened, ["roles"]);
  assert.deepEqual(nav.parseNavigationLocation("view:roles-hub"), {
    kind: "view",
    view: "roles-hub",
  });
});

test("every wiring point of the planning hub also wires the roles hub", () => {
  // Shared lists: the entry list, the switch normalization, the icons.
  for (const id of ["planning", "roles"]) {
    assert.ok(shortcuts.SIDEBAR_SHORTCUTS.some((entry) => entry.id === id), id);
    assert.equal(typeof shortcuts.normalizeSidebarShortcuts({})[id], "boolean", id);
    assert.ok(SIDEBAR_SHORTCUT_ICONS[id], `${id} icon`);
  }
  assert.deepEqual(
    Object.keys(SIDEBAR_SHORTCUT_ICONS).sort(),
    shortcuts.SIDEBAR_SHORTCUTS.map((entry) => entry.id).sort(),
  );
  // Settings search finds the sidebar switches by either name.
  const sidebarEntry = searchIndex.SETTINGS_SEARCH_INDEX.find(
    (entry) => entry.anchor === "sidebar-shortcuts",
  );
  for (const id of ["planning", "roles"]) assert.ok(sidebarEntry.keywords.includes(id), id);

  // The page itself: a lazily loaded branch in the shared application view.
  const applicationView = repo("crates/agent-ui/src/application/ApplicationView.tsx");
  for (const view of ["planning-hub", "roles-hub"]) {
    assert.ok(applicationView.includes(`activeView === "${view}"`), view);
  }
  assert.match(applicationView, /lazy\(\(\) =>\s*import\("\.\.\/pages\/roles\/RolesPage"\)/);

  // Both hosts decide visibility with the same helper in all three places (sidebar, palette,
  // history), so none of them can show the entry without the backend's roles.
  for (const host of [
    "crates/agent-gui/src/pages/ChatPage.tsx",
    "crates/agent-gateway/web/src/app/GatewayAppView.tsx",
  ]) {
    const source = repo(host);
    assert.doesNotMatch(source, /normalizeSidebarShortcuts\(/, host);
    assert.equal(source.match(/visibleSidebarShortcuts\(settings\)/g)?.length, 3, host);
    assert.match(source, /onStartConversationWithRole=/, host);
  }

  // The settings switch for the entry only while the backend has roles.
  assert.match(
    repo("crates/agent-ui/src/pages/settings/SidebarShortcutsSection.tsx"),
    /id !== "roles" \|\| settings\.rolesRevision !== undefined/,
  );
  // WebUI browser title of the page.
  assert.match(
    repo("crates/agent-gateway/web/src/app/hooks/useGatewayChatPresentation.tsx"),
    /activeView === "roles-hub"\) return translate\("settings\.navRoles"/,
  );
  // The entry's name in both languages.
  for (const table of ["zhCNSettings", "enUSSettings"]) {
    assert.match(
      repo(`crates/agent-ui/src/i18n/translations/${table}.ts`),
      /"settings\.navRoles":/,
      table,
    );
  }
});
