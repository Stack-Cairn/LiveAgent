// A message reloaded from K-brain's history carries no record of the roles it named (K-brain does
// not return referenced_roles): its role tokens read as text. A message this window sent keeps
// its record across the history rebuild after the turn, so only its named role is a chip.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { convertMessages } = loader.loadModule("src/lib/kbrain/history.ts");
const { rememberNamedRoles } = loader.loadModule("src/lib/kbrain/namedRoles.ts");
const { getUserMessageNamedRoleIds } = loader.loadModule(
  "@liveagent/ui/lib/chat/uploadedFiles.ts",
);
const { tokenizeUserMessage } = loader.loadModule("@liveagent/ui/lib/chat/userMessageText.ts");

const text = "ask [role: Reviewer](role:reviewer) and [role: Planner](role:planner)";
const shownRoles = (message) =>
  tokenizeUserMessage(text, [], { namedRoleIds: getUserMessageNamedRoleIds(message) })
    .filter((segment) => segment.type === "role")
    .map((segment) => segment.reference.id);

test("a reloaded message without a record shows its role tokens as text", () => {
  const [old] = convertMessages([{ id: "u-old", role: "user", content: [{ type: "text", text }] }]);
  assert.deepEqual(getUserMessageNamedRoleIds(old), []);
  assert.deepEqual(shownRoles(old), []);
  const plain = tokenizeUserMessage(text, [], { namedRoleIds: [] })
    .map((segment) => (segment.type === "text" ? segment.value : ""))
    .join("");
  assert.equal(plain, "ask @Reviewer and @Planner");
});

test("a message sent here keeps the roles it named across the history rebuild", () => {
  rememberNamedRoles("u-new", ["reviewer"]);
  const [sent] = convertMessages([{ id: "u-new", role: "user", content: [{ type: "text", text }] }]);
  assert.deepEqual(shownRoles(sent), ["reviewer"], "only the named role is a chip");
});
