// Session roles regression: the role table is saved whole (PUT /v1/roles), so whatever
// the read drops is erased from K-brain by the next unrelated edit. K-brain and LiveAgent update
// independently; a newer K-brain's GET returns roles valid for it, e.g. an access value or avatar
// color this LiveAgent does not know. rolesFromWire downgrades them (access removed = default,
// writable; color forced to gray), and toggling any other role writes the downgrade back.
// Summaries already treat an unknown access as read-only (readSessionRole); the table must at
// least not turn such a role writable.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const roles = loader.loadModule("@liveagent/ui/lib/settings/roles.ts");

test("a role with an access value from a newer K-brain keeps it through load and save", () => {
  const fromNewerKBrain = [
    {
      id: "auditor",
      name: "Auditor",
      description: "",
      prompt: "",
      enabled: true,
      access: "restricted",
      avatar: { glyph: "A", color: "pink" },
    },
    { id: "other", name: "Other", description: "", prompt: "", enabled: true },
  ];
  const loaded = roles.rolesFromWire(fromNewerKBrain);
  // The user disables the unrelated role; the whole table goes back.
  const edited = loaded.map((role) => (role.id === "other" ? { ...role, enabled: false } : role));
  const written = roles.rolesToWire(edited).find((role) => role.id === "auditor");
  assert.equal(written.access, "restricted", "the auditor's access is written back as default");
  assert.equal(written.avatar?.color, "pink", "the auditor's color is rewritten");
});
