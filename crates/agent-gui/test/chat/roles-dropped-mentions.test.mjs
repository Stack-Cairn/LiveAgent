// The WebUI's role table can lag the desktop's for a moment. A role the WebUI named that the
// desktop's table no longer has enabled is dropped from the run; the desktop records only the
// roles the run names on the message and tells the WebUI which mentions it dropped.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { publishComposerRoles } = loader.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");
const { draftMentionReferences, recordNamedRoles } = loader.loadModule(
  "src/pages/chat/runtime/draftMentions.ts",
);
const { getUserMessageNamedRoleIds } = loader.loadModule(
  "@liveagent/ui/lib/chat/uploadedFiles.ts",
);
const { createGatewayBridgeEventController } = loader.loadModule(
  "src/lib/chat/conversation/run/gatewayBridgeEvents.ts",
);

const role = (id, enabled) => ({ id, name: id, description: "", prompt: "", enabled });
const draft = {
  roleMentions: [
    { id: "reviewer", name: "Reviewer" },
    { id: "planner", name: "Planner" },
  ],
};

test("a role the desktop's table refused is dropped, recorded and reported", () => {
  // The desktop's table: the planner was disabled after the WebUI read its table.
  publishComposerRoles({
    supported: true,
    mentionable: true,
    roles: [role("reviewer", true), role("planner", false)],
    canChoose: () => true,
  });
  const mentions = draftMentionReferences(draft, "conv-1", true);
  assert.deepEqual(
    mentions.namedRoles.map((item) => item.id),
    ["reviewer"],
  );
  assert.deepEqual(mentions.droppedRoles, [{ id: "planner", name: "Planner" }]);

  const message = { role: "user", id: "user-1", content: "hi", timestamp: 1 };
  recordNamedRoles(message, mentions);
  assert.deepEqual(getUserMessageNamedRoleIds(message), ["reviewer"]);

  const sent = [];
  const controller = createGatewayBridgeEventController({
    conversationId: "conv-1",
    requestId: "request-1",
    enabled: true,
    sendEvent: (_requestId, event) => {
      sent.push(event);
    },
  });
  controller.queueUserMessage("hi", [], { messageId: "user-1", roles: mentions });
  assert.deepEqual(sent[0].named_role_ids, ["reviewer"]);
  assert.deepEqual(sent[0].dropped_roles, [{ id: "planner", name: "Planner" }]);
});

test("in plan mode no role is named and none is reported dropped", () => {
  publishComposerRoles({
    supported: true,
    mentionable: true,
    roles: [role("reviewer", true)],
    canChoose: () => true,
  });
  const mentions = draftMentionReferences(draft, "conv-1", false);
  assert.deepEqual(mentions.namedRoles, []);
  assert.deepEqual(mentions.droppedRoles, []);
});
