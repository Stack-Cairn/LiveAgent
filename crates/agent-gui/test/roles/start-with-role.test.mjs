// "Start a conversation with it" on the roles page: the desktop opens a new draft, the role
// becomes the draft's pending role (what the composer's role picker shows and the first message
// creates the session with), the chat view comes forward and the composer gets focus. A role
// that cannot be used starts nothing, so no conversation is opened without the chosen role.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const composerRoles = loader.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");
const { createHubNavigation } = loader.loadModule("src/pages/chat/workbench/hubNavigation.ts");

const role = (id, enabled = true) => ({ id, name: id, description: "", prompt: "", enabled });

function publish(roles, supported = true) {
  composerRoles.publishComposerRoles({ supported, roles, canChoose: () => true });
}

function desktop() {
  const calls = [];
  let drafts = 0;
  const navigation = createHubNavigation({
    cacheComposerDraft: () => calls.push(["cacheDraft"]),
    setRightDockOpen: (open) => calls.push(["rightDock", open]),
    setActiveView: (view) => calls.push(["view", view]),
    startConversation: () => {
      drafts += 1;
      calls.push(["start"]);
      return `draft-${drafts}`;
    },
    focusComposer: () => calls.push(["focus"]),
  });
  return { calls, navigation };
}

const frames = () => new Promise((resolve) => setTimeout(resolve, 20));

test("starting with a role opens a new draft with that role pending and focuses the composer", async () => {
  publish([role("reviewer"), role("writer")]);
  const { calls, navigation } = desktop();
  navigation.startWithRole("reviewer");
  assert.deepEqual(calls, [["view", "chat"], ["start"]]);
  assert.equal(composerRoles.pendingRoleId("draft-1"), "reviewer");
  await frames();
  assert.deepEqual(calls.at(-1), ["focus"]);
  // A second start opens another draft; the first keeps its own role.
  navigation.startWithRole("writer");
  assert.equal(composerRoles.pendingRoleId("draft-2"), "writer");
  assert.equal(composerRoles.pendingRoleId("draft-1"), "reviewer");
});

test("a disabled, deleted or unsupported role opens no conversation", async () => {
  for (const [roles, supported, roleId] of [
    [[role("reviewer", false)], true, "reviewer"],
    [[role("writer")], true, "reviewer"],
    [[role("reviewer")], false, "reviewer"],
  ]) {
    publish(roles, supported);
    const { calls, navigation } = desktop();
    navigation.startWithRole(roleId);
    await frames();
    assert.deepEqual(calls, [], `${roleId} supported=${supported}`);
  }
});

test("hubs open from every entry the same way: draft kept, dock closed, then the hub", () => {
  const { calls, navigation } = desktop();
  navigation.openResource("roles");
  navigation.openView("planning-hub");
  assert.deepEqual(calls, [
    ["cacheDraft"],
    ["rightDock", false],
    ["view", "roles-hub"],
    ["cacheDraft"],
    ["rightDock", false],
    ["view", "planning-hub"],
  ]);
});
