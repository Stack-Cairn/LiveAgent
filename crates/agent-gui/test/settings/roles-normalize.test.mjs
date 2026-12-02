// Session roles (K-brain session_roles): reading roles of either shape, writing K-brain's wire
// shape, the form's checks (the same limits as K-brain's validateRole), the settings fields and
// the summary's role snapshot with its display cleanup.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const roles = loader.loadModule("@liveagent/ui/lib/settings/roles.ts");
const settings = loader.loadModule("src/lib/settings/index.ts");

const wire = {
  id: "role-1",
  name: " Reviewer ",
  description: "Reads diffs",
  prompt: "Review carefully.\n\tTabs stay.",
  enabled: true,
  avatar: { glyph: "🧐", color: "teal" },
  model: { provider: "openai", model: "gpt-x", reasoning: "high" },
  access: "readonly",
};

test("roles convert between K-brain's wire shape and the settings shape both ways", () => {
  const [role] = roles.rolesFromWire([wire]);
  assert.deepEqual(role, {
    id: "role-1",
    name: "Reviewer",
    description: "Reads diffs",
    prompt: "Review carefully.\n\tTabs stay.",
    enabled: true,
    avatar: { glyph: "🧐", color: "teal" },
    model: { customProviderId: "openai", model: "gpt-x", reasoning: "high" },
    access: "readonly",
  });
  assert.deepEqual(roles.rolesToWire([role]), [{ ...wire, name: "Reviewer" }]);
  // The settings shape reads back the same.
  assert.deepEqual(roles.rolesFromWire([role]), [role]);
  // Unset optional fields stay out of the wire shape; "default" access is the default.
  const [plain] = roles.rolesFromWire([
    { id: "r2", name: "Plain", description: "", prompt: "", enabled: false, access: "default" },
  ]);
  assert.deepEqual(roles.rolesToWire([plain]), [
    { id: "r2", name: "Plain", description: "", prompt: "", enabled: false },
  ]);
});

test("reading drops bad IDs and duplicates, shows unknown colors and reasoning with fallbacks, keeps every role", () => {
  const read = roles.rolesFromWire([
    { id: "bad id", name: "x" },
    { id: "", name: "x" },
    null,
    { id: "ok", name: "A", avatar: { glyph: "A", color: "magenta" }, model: { model: "m", reasoning: "huge" } },
    { id: "ok", name: "Duplicate" },
  ]);
  assert.equal(read.length, 1);
  assert.deepEqual(read[0].avatar, { glyph: "A", color: "gray" });
  assert.deepEqual(read[0].model, { customProviderId: "", model: "m" });
  const many = Array.from({ length: 140 }, (_, index) => ({ id: `r${index}`, name: "n" }));
  // Not cut at K-brain's limit: K-brain enforces it, counting entries this version cannot see.
  assert.equal(roles.rolesFromWire(many).length, 140);
  assert.deepEqual(roles.rolesFromWire("nope"), []);
});

test("values and fields a newer K-brain sends go back unchanged unless the user changed them", () => {
  const [role] = roles.rolesFromWire([
    {
      id: "future",
      name: "Future",
      description: "",
      prompt: "",
      enabled: true,
      access: "restricted",
      avatar: { glyph: "F", color: "pink" },
      model: { provider: "p", model: "m", reasoning: "ultra" },
      tools: ["read"],
    },
  ]);
  // Shown with fallbacks: unknown access as read-only (as summaries), unknown color as gray.
  assert.equal(role.access, "readonly");
  assert.equal(role.avatar.color, "gray");
  assert.deepEqual(role.model, { customProviderId: "p", model: "m" });
  const [same] = roles.rolesToWire([{ ...role, enabled: false }]);
  assert.equal(same.access, "restricted");
  assert.deepEqual(same.avatar, { glyph: "F", color: "pink" });
  assert.deepEqual(same.model, { provider: "p", model: "m", reasoning: "ultra" });
  assert.deepEqual(same.tools, ["read"]);
  assert.equal(same.enabled, false);
  // Fields the user changed in the form are written as set.
  const [changed] = roles.rolesToWire([
    {
      ...role,
      access: undefined,
      avatar: { glyph: "F", color: "red" },
      model: { customProviderId: "p", model: "m", reasoning: "low" },
    },
  ]);
  assert.equal("access" in changed, false);
  assert.deepEqual(changed.avatar, { glyph: "F", color: "red" });
  assert.deepEqual(changed.model, { provider: "p", model: "m", reasoning: "low" });
  assert.deepEqual(changed.tools, ["read"]);
});

test("the form rejects what K-brain's validateRole rejects", () => {
  const base = { name: "Reviewer", description: "", prompt: "" };
  assert.equal(roles.roleFieldProblem(base), null);
  assert.equal(roles.roleFieldProblem({ ...base, name: "  " }), "name");
  assert.equal(roles.roleFieldProblem({ ...base, name: "x".repeat(41) }), "name");
  // 40 characters counted as code points, so 40 emoji fit.
  assert.equal(roles.roleFieldProblem({ ...base, name: "😀".repeat(40) }), null);
  assert.equal(roles.roleFieldProblem({ ...base, name: "two\nlines" }), "name");
  assert.equal(roles.roleFieldProblem({ ...base, name: "zero​width" }), "name");
  assert.equal(roles.roleFieldProblem({ ...base, name: "bidi‮flip" }), "name");
  assert.equal(roles.roleFieldProblem({ ...base, description: "d".repeat(201) }), "description");
  assert.equal(roles.roleFieldProblem({ ...base, description: "line\nbreak\ttab" }), null);
  assert.equal(roles.roleFieldProblem({ ...base, description: "bell\u0007" }), "description");
  assert.equal(roles.roleFieldProblem({ ...base, prompt: "p".repeat(20001) }), "prompt");
  assert.equal(roles.roleFieldProblem({ ...base, prompt: "nul\u0000" }), "prompt");
  const avatar = (glyph) => ({ ...base, avatar: { glyph, color: "red" } });
  assert.equal(roles.roleFieldProblem(avatar("👩‍💻")), null, "ZWJ sequences are allowed");
  assert.equal(roles.roleFieldProblem(avatar("")), "glyph");
  assert.equal(roles.roleFieldProblem(avatar("abcdefghi")), "glyph");
  assert.equal(roles.roleFieldProblem(avatar("a​b")), "glyph");
  const model = (value) => ({ ...base, model: { customProviderId: "p", model: value } });
  assert.equal(roles.roleFieldProblem(model("m")), null);
  assert.equal(roles.roleFieldProblem(model(" ")), "model");
  assert.equal(roles.roleFieldProblem(model("a\nb")), "model");
});

test("the settings keep the role revision only when the backend has roles", () => {
  const defaults = settings.getDefaultSettings();
  assert.deepEqual(defaults.roles, []);
  assert.equal("rolesRevision" in defaults, false);
  const withRoles = settings.normalizeSettings({ roles: [wire], rolesRevision: 4 });
  assert.equal(withRoles.rolesRevision, 4);
  assert.equal(withRoles.roles[0].model.customProviderId, "openai");
  for (const revision of [undefined, -1, 1.5, "4", null]) {
    const normalized = settings.normalizeSettings({ roles: [wire], rolesRevision: revision });
    assert.equal("rolesRevision" in normalized, false, `revision=${revision}`);
  }
  const updated = roles.updateRoles(withRoles, [{ ...withRoles.roles[0], enabled: false }]);
  assert.equal(updated.roles[0].enabled, false);
  assert.equal(updated.rolesRevision, 4);
});

test("a summary's role is read only from the backend's field, cleaned for display", () => {
  assert.equal(roles.readSessionRole(undefined), undefined);
  assert.equal(roles.readSessionRole("role-1"), undefined);
  assert.equal(roles.readSessionRole({ name: "No id" }), undefined);
  assert.deepEqual(
    roles.readSessionRole({
      id: "role-1",
      name: "Re‮viewer\nX",
      avatar: { glyph: "👩‍💻👍", color: "neon" },
      access: "something-new",
      prompt: "not shown",
    }),
    {
      id: "role-1",
      name: "Reviewer X",
      avatar: { glyph: "👩‍💻", color: "gray" },
      access: "readonly",
    },
  );
  assert.deepEqual(roles.readSessionRole({ id: "r", access: "default" }), { id: "r", name: "r" });
  assert.equal(roles.sameSessionRole({ id: "r", name: "a" }, { id: "r", name: "a" }), true);
  assert.equal(roles.sameSessionRole({ id: "r", name: "a" }, { id: "r", name: "b" }), false);
  assert.equal(roles.sameSessionRole(undefined, { id: "r", name: "a" }), false);
});

test("an avatar glyph keeps its first whole grapheme", () => {
  assert.equal(roles.roleGlyph("👨‍👩‍👧 family"), "👨‍👩‍👧");
  assert.equal(roles.roleGlyph("🇨🇳"), "🇨🇳");
  assert.equal(roles.roleGlyph("审查"), "审");
  assert.equal(roles.roleGlyph("\u0007"), "");
  assert.equal(roles.roleDisplayText(" a​b\tc "), "ab c");
});
