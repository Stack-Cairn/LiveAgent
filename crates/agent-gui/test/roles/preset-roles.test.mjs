// Preset roles (roles page): both languages have the same IDs, every preset passes the role
// form's checks (the same limits K-brain's validateRole applies), and adding them appends only
// the IDs the table does not have yet, all in one change of the table, enabled and without a
// model. If the validation rules or the list change, these tests say which preset broke.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { presetRoles } = loader.loadModule("@liveagent/ui/lib/roles/presetRoles.ts");
const { addPresetRolesEdit } = loader.loadModule("@liveagent/ui/lib/roles/roleEdits.ts");
const roles = loader.loadModule("@liveagent/ui/lib/settings/roles.ts");
const settingsModule = loader.loadModule("src/lib/settings/index.ts");

const zh = presetRoles("zh-CN");
const en = presetRoles("en-US");
const EXPECTED_IDS = [
  "preset-planner",
  "preset-frontend",
  "preset-backend",
  "preset-reviewer",
  "preset-researcher",
  "preset-writer",
];
const READONLY_SENTENCE_ZH = "你不能修改文件，需要改动时在结果里说明要改哪里。";

test("both languages list the same six preset IDs in K-brain's ID shape", () => {
  assert.deepEqual(
    zh.map((role) => role.id),
    EXPECTED_IDS,
  );
  assert.deepEqual(
    en.map((role) => role.id),
    EXPECTED_IDS,
  );
  for (const role of [...zh, ...en]) {
    assert.match(role.id, /^[A-Za-z0-9_-]{1,64}$/, role.id);
  }
  // The interface language picks the set; other locales get English.
  assert.deepEqual(presetRoles("zh-TW")[0].name, zh[0].name);
  assert.deepEqual(presetRoles("fr-FR")[0].name, en[0].name);
});

test("every preset passes the role form's checks and survives the settings normalization", () => {
  for (const role of [...zh, ...en]) {
    assert.equal(roles.roleFieldProblem(role), null, `${role.id} (${role.name})`);
    assert.ok([...role.name].length <= roles.ROLE_LIMITS.name, role.id);
    assert.ok([...role.description].length <= roles.ROLE_LIMITS.description, role.id);
    assert.ok([...role.prompt].length <= roles.ROLE_LIMITS.prompt, role.id);
    assert.equal(role.enabled, true);
    assert.equal(role.model, undefined, `${role.id} follows the session's model`);
    assert.ok(role.avatar && roles.ROLE_AVATAR_COLORS.includes(role.avatar.color), role.id);
    assert.equal(roles.roleGlyph(role.avatar.glyph), role.avatar.glyph, `${role.id} one glyph`);
  }
  const normalized = settingsModule.normalizeSettings({ rolesRevision: 1, roles: zh }).roles;
  assert.deepEqual(normalized, zh, "the settings keep presets unchanged");
});

test("the reviewer and the researcher are read-only and say they cannot modify files", () => {
  for (const set of [zh, en]) {
    const readonly = set.filter((role) => role.access === "readonly").map((role) => role.id);
    assert.deepEqual(readonly, ["preset-reviewer", "preset-researcher"]);
  }
  for (const role of zh.filter((item) => item.access === "readonly")) {
    assert.ok(role.prompt.includes(READONLY_SENTENCE_ZH), role.id);
  }
  for (const role of en.filter((item) => item.access === "readonly")) {
    assert.match(role.prompt, /You cannot modify files/, role.id);
  }
});

test("each prompt has 4 to 8 lines covering duties, limits and what to hand back", () => {
  for (const role of zh) {
    const lines = role.prompt.split("\n");
    assert.ok(lines.length >= 4 && lines.length <= 8, `${role.id}: ${lines.length} lines`);
    assert.match(role.prompt, /负责：/, role.id);
    assert.match(role.prompt, /不负责：/, role.id);
    assert.match(role.prompt, /交回结果时包含：/, role.id);
    // Writing rules: no vague modifiers, no "not X but Y" contrast.
    assert.doesNotMatch(role.prompt + role.description, /核心|关键|赋能|驱动|彰显/, role.id);
    assert.doesNotMatch(role.prompt + role.description, /不是[^。；]*而是/, role.id);
  }
  for (const role of en) {
    const lines = role.prompt.split("\n");
    assert.ok(lines.length >= 4 && lines.length <= 8, `${role.id}: ${lines.length} lines`);
    assert.match(role.prompt, /You do:/, role.id);
    assert.match(role.prompt, /You do not:/, role.id);
    assert.match(role.prompt, /When you hand back, include:/, role.id);
  }
});

const settingsWith = (table) => settingsModule.normalizeSettings({ rolesRevision: 4, roles: table });

test("adding presets to an empty table adds all six, enabled, in one change", () => {
  const outcome = addPresetRolesEdit(settingsWith([]), zh);
  assert.equal(outcome.kind, "added");
  assert.deepEqual(outcome.ids, EXPECTED_IDS);
  assert.deepEqual(
    outcome.settings.roles.map((role) => [role.id, role.enabled]),
    EXPECTED_IDS.map((id) => [id, true]),
  );
  assert.equal(outcome.settings.rolesRevision, 4, "saved against the revision it was read at");
});

test("adding presets again adds only the ones missing and keeps the user's roles", () => {
  const mine = { id: "role-mine", name: "Mine", description: "", prompt: "", enabled: false };
  // The user deleted the writer and edited (and disabled) the reviewer.
  const table = [
    mine,
    ...zh
      .filter((role) => role.id !== "preset-writer")
      .map((role) =>
        role.id === "preset-reviewer" ? { ...role, name: "严格审查", enabled: false } : role,
      ),
  ];
  const outcome = addPresetRolesEdit(settingsWith(table), en);
  assert.equal(outcome.kind, "added");
  assert.deepEqual(outcome.ids, ["preset-writer"]);
  const byId = new Map(outcome.settings.roles.map((role) => [role.id, role]));
  assert.equal(byId.get("preset-writer").name, "Writer", "the interface language's text");
  assert.equal(byId.get("preset-reviewer").name, "严格审查", "an edited preset is not reset");
  assert.equal(byId.get("preset-reviewer").enabled, false);
  assert.equal(byId.get("role-mine").enabled, false);
  assert.equal(outcome.settings.roles.length, 7);
});

test("nothing to add, or more than the role limit, changes nothing", () => {
  assert.deepEqual(addPresetRolesEdit(settingsWith(zh), en), { kind: "none" });
  const almostFull = Array.from({ length: roles.ROLE_LIMITS.roles - 2 }, (_, index) => ({
    id: `role-${index}`,
    name: `Role ${index}`,
    description: "",
    prompt: "",
    enabled: true,
  }));
  assert.deepEqual(addPresetRolesEdit(settingsWith(almostFull), zh), {
    kind: "overLimit",
    count: 6,
  });
});
