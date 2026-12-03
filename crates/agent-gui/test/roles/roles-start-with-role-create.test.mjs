// From the roles page's "start a conversation with it" to the create request.
// The page action leaves the role pending on the new draft; the draft's first turn creates the
// K-brain session with that role_id and keeps the session only when K-brain names the role back.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const composerRoles = loader.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");
const { createHubNavigation } = loader.loadModule("src/pages/chat/workbench/hubNavigation.ts");
const { createKBrainSessionFor } = loader.loadModule("src/lib/kbrain/sessionRoles.ts");

test("a conversation started from the roles page is created with the role", async () => {
  composerRoles.publishComposerRoles({
    supported: true,
    roles: [
      { id: "preset-reviewer", name: "Reviewer", description: "", prompt: "p", enabled: true },
    ],
    canChoose: () => true,
  });
  const navigation = createHubNavigation({
    cacheComposerDraft: () => {},
    setRightDockOpen: () => {},
    setActiveView: () => {},
    startConversation: () => "draft-review-1",
    focusComposer: () => {},
  });
  navigation.startWithRole("preset-reviewer");
  assert.equal(composerRoles.pendingRoleId("draft-review-1"), "preset-reviewer");

  const requests = [];
  const deleted = [];
  const client = {
    async createSession(input) {
      requests.push(input);
      return {
        id: "kb-1",
        title: "",
        role: { id: input.role_id, name: "Reviewer", access: "readonly" },
      };
    },
    async deleteSession(id) {
      deleted.push(id);
    },
  };
  const created = await createKBrainSessionFor(
    client,
    "draft-review-1",
    undefined,
    { cwd: "D:/work", model: { provider: "p", model: "m" } },
    { supported: async () => true },
  );
  assert.equal(created.id, "kb-1");
  assert.equal(requests.length, 1);
  assert.equal(requests[0].role_id, "preset-reviewer");
  assert.deepEqual(deleted, []);
  composerRoles.setPendingRole("draft-review-1", null);
});
