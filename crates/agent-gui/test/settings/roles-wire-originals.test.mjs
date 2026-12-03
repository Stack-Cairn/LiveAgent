// roles.ts keeps each role "as K-brain last sent it" (wireOriginals, by ID) so a newer
// K-brain's fields survive a write-back. A role created later with the same ID as a deleted one
// (the preset IDs are fixed) must not be written with the deleted role's leftover fields: here
// a newer K-brain's "tools" restriction and an access value this version does not know, which
// the user never set on the new preset.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const roles = loader.loadModule("@liveagent/ui/lib/settings/roles.ts");
const edits = loader.loadModule("@liveagent/ui/lib/roles/roleEdits.ts");
const { presetRoles } = loader.loadModule("@liveagent/ui/lib/roles/presetRoles.ts");

test("a preset added again after its deletion is written without the deleted role's fields", () => {
  // The table as a newer K-brain returns it: the preset reviewer, edited elsewhere, with a
  // field and an access value this version does not know.
  const fromKBrain = roles.rolesFromWire([
    {
      id: "preset-reviewer",
      name: "Old reviewer",
      description: "",
      prompt: "old",
      enabled: true,
      access: "readonly-strict",
      tools: { deny: ["Bash", "WebFetch"] },
    },
  ]);
  let settings = { roles: fromKBrain, rolesRevision: 3 };

  // The user deletes it, then adds the presets again from the roles page.
  settings = edits.removeRoleEdit(settings, "preset-reviewer");
  assert.deepEqual(settings.roles, []);
  const outcome = edits.addPresetRolesEdit(settings, presetRoles("en-US"));
  assert.equal(outcome.kind, "added");

  const written = roles
    .rolesToWire(outcome.settings.roles)
    .find((role) => role.id === "preset-reviewer");
  assert.equal(written.prompt.startsWith("You are the reviewer."), true);
  assert.equal(Object.hasOwn(written, "tools"), false, "the deleted role's field is not written");
  assert.equal(written.access, "readonly", "the preset's own access is written");
});
