// The roles page in the WebUI: the entry is visible only when the settings snapshot of the target
// carries the role table's revision (desktop with K-brain roles, or the K-brain relay; an older
// desktop sends none), and "start a conversation with it" opens a new local draft in the active
// project with the role pending, then shows the chat. Opening the hub itself is covered with the
// other hubs in resource-hub-navigation.test.mjs.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader({ rootDir: fileURLToPath(new URL("../", import.meta.url)) });
const { createGatewayRoleStarter } = loader.loadModule(
  "src/app/gatewayConversationActions.ts",
);
const composerRoles = loader.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");
const { visibleSidebarShortcuts } = loader.loadModule(
  "@liveagent/ui/lib/settings/sidebarShortcuts.ts",
);
const sync = loader.loadModule("@liveagent/ui/lib/settings/sync.ts");
const { normalizeSettings } = loader.loadModule("src/lib/settings/index.ts");

const role = (id, enabled = true) => ({ id, name: id, description: "", prompt: "", enabled });

test("the roles entry follows the revision in the target's settings snapshot", () => {
  const local = normalizeSettings({});
  assert.equal(visibleSidebarShortcuts(local).roles, false, "before any snapshot");
  const withRoles = sync.applyGatewaySettingsSyncPayload(local, {
    roles: [role("reviewer")],
    rolesRevision: 7,
  });
  assert.equal(visibleSidebarShortcuts(withRoles).roles, true);
  // A target without roles sends null; an older desktop sends nothing and nothing changes.
  const without = sync.applyGatewaySettingsSyncPayload(withRoles, { roles: [], rolesRevision: null });
  assert.equal(visibleSidebarShortcuts(without).roles, false);
  assert.equal(visibleSidebarShortcuts(sync.applyGatewaySettingsSyncPayload(local, {})).roles, false);
});

function starter(workdir) {
  const calls = [];
  const start = createGatewayRoleStarter({
    setActiveView: (view) => calls.push(["view", view]),
    startNewConversation: (options) => {
      calls.push(["start", options]);
      return "local-draft-1";
    },
    composerRef: { current: { focus: () => calls.push(["focus"]) } },
    workdir,
  });
  return { calls, start };
}

test("starting with a role opens a draft in the active project with the role pending", async () => {
  composerRoles.publishComposerRoles({
    supported: true,
    roles: [role("reviewer")],
    canChoose: () => true,
  });
  const { calls, start } = starter("/work/app");
  start("reviewer");
  assert.deepEqual(calls, [
    ["view", "chat"],
    ["start", { workdir: "/work/app", preserveCurrentComposerDraft: true }],
  ]);
  assert.equal(composerRoles.pendingRoleId("local-draft-1"), "reviewer");
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.deepEqual(calls.at(-1), ["focus"]);
});

test("a disabled role or a target without roles starts nothing", async () => {
  for (const [roles, supported] of [
    [[role("reviewer", false)], true],
    [[role("reviewer")], false],
  ]) {
    composerRoles.publishComposerRoles({ supported, roles, canChoose: () => true });
    const { calls, start } = starter("");
    start("reviewer");
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.deepEqual(calls, []);
  }
});
