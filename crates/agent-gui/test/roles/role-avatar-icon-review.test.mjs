// Independent review of the role avatar icon change (1692fe92).
// 1. A failing regression: RoleModal stores roleIconGlyph(name) as an icon avatar's glyph, and
//    the user has no glyph field any more. A name whose first grapheme is longer than the glyph
//    limit (8 code points) makes the form refuse with "glyph" and nothing in the form fixes it.
// 2. The capability / original-icon priority table (passes; documents the combinations checked).
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const roles = loader.loadModule("@liveagent/ui/lib/settings/roles.ts");
const sync = loader.loadModule("@liveagent/ui/lib/settings/sync.ts");
const settings = loader.loadModule("src/lib/settings/index.ts");

// What RoleModal.tsx builds for an icon avatar (data.avatar), then checks with roleFieldProblem.
function iconFormData(name) {
  return {
    name: name.trim(),
    description: "",
    prompt: "",
    avatar: { glyph: roles.roleIconGlyph(name), color: "blue", icon: "shield" },
  };
}

test("an icon avatar's derived glyph never blocks a valid name", () => {
  // One grapheme: a base letter with nine combining marks (10 code points). The name itself is
  // valid (one line, under the name limit), and an icon is picked.
  const name = `e${"́".repeat(9)}ditor`;
  assert.equal(roles.roleFieldProblem({ name, description: "", prompt: "" }), null);
  const data = iconFormData(name);
  // Expected: the glyph the form derives on its own passes the form's own check.
  assert.equal(roles.roleFieldProblem(data), null, JSON.stringify(data.avatar.glyph));
});

test("icon priority: capability flag x backend original x edit", () => {
  roles.forgetRoleWireOriginals();
  const wire = (id, avatar) => ({ id, name: "R", description: "", prompt: "p", enabled: true, avatar });
  const [withIcon, withoutIcon] = roles.rolesFromWire([
    wire("a", { glyph: "R", color: "blue", icon: "shield" }),
    wire("b", { glyph: "🧐", color: "teal" }),
  ]);
  const fresh = { ...withoutIcon, id: "c", avatar: { glyph: "R", color: "red", icon: "shield" } };
  const cases = [
    // [role, flag, expected avatar]
    [withIcon, false, { glyph: "R", color: "blue", icon: "shield" }], // unchanged: original
    [{ ...withIcon, avatar: { ...withIcon.avatar, color: "red" } }, false, { glyph: "R", color: "red", icon: "shield" }],
    [{ ...withIcon, avatar: { glyph: "🔍", color: "blue" } }, true, { glyph: "🔍", color: "blue" }],
    [{ ...withoutIcon, avatar: { glyph: "R", color: "teal", icon: "shield" } }, false, { glyph: "R", color: "teal" }],
    [{ ...withoutIcon, avatar: { glyph: "R", color: "teal", icon: "shield" } }, true, { glyph: "R", color: "teal", icon: "shield" }],
    [fresh, false, { glyph: "R", color: "red" }],
    [fresh, true, { glyph: "R", color: "red", icon: "shield" }],
  ];
  for (const [role, avatarIcons, expected] of cases) {
    assert.deepEqual(roles.rolesToWire([role], { avatarIcons })[0].avatar, expected, `${role.id} ${avatarIcons}`);
  }

  // WebUI → desktop: the update payload never carries the flag, so the desktop keeps its own.
  const desktop = settings.normalizeSettings({ roles: [withIcon], rolesRevision: 4, roleAvatarIcons: true });
  const webPrev = sync.applyGatewaySettingsSyncPayload(
    settings.normalizeSettings({}),
    sync.buildGatewaySettingsSyncPayload(desktop),
  );
  assert.equal(webPrev.roleAvatarIcons, true);
  const webNext = { ...webPrev, roles: [...webPrev.roles, fresh] };
  const update = sync.buildGatewaySettingsSyncUpdatePayload(webPrev, webNext, { rolesWriter: "tab" });
  assert.equal(Object.hasOwn(update, "roleAvatarIcons"), false);
  assert.equal(update.roles.at(-1).avatar.icon, "shield");
  const applied = sync.applyGatewaySettingsSyncPayload(desktop, update);
  assert.equal(applied.roleAvatarIcons, true);
  assert.equal(roles.rolesToWire(applied.roles, { avatarIcons: true }).at(-1).avatar.icon, "shield");

  // An old desktop snapshot (no flag): the WebUI sends no new icon.
  const oldWeb = sync.applyGatewaySettingsSyncPayload(settings.normalizeSettings({}), {
    roles: [wire("b", { glyph: "🧐", color: "teal" })],
    rolesRevision: 4,
  });
  assert.notEqual(oldWeb.roleAvatarIcons, true);
  const oldUpdate = sync.buildGatewaySettingsSyncUpdatePayload(oldWeb, {
    ...oldWeb,
    roles: [{ ...oldWeb.roles[0], avatar: { glyph: "R", color: "teal", icon: "shield" } }],
  });
  assert.deepEqual(oldUpdate.roles[0].avatar, { glyph: "R", color: "teal" });
  roles.forgetRoleWireOriginals();
});
