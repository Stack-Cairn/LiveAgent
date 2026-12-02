// Session roles over the Gateway settings sync: the snapshot carries K-brain's role table in its
// wire shape and its revision (null without roles), an edit carries the revision it was made on,
// the receiving side takes both, and the browser never stores a copy.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const sync = loader.loadModule("@liveagent/ui/lib/settings/sync.ts");
const settings = loader.loadModule("src/lib/settings/index.ts");

const role = {
  id: "r1",
  name: "Reviewer",
  description: "",
  prompt: "p",
  enabled: true,
  model: { customProviderId: "openai", model: "gpt-x", reasoning: "low" },
  access: "readonly",
};

test("the snapshot carries the wire-shaped roles and the revision, or null without roles", () => {
  const withRoles = settings.normalizeSettings({ roles: [role], rolesRevision: 9 });
  const payload = sync.buildGatewaySettingsSyncPayload(withRoles);
  assert.equal(payload.rolesRevision, 9);
  assert.deepEqual(payload.roles, [
    {
      id: "r1",
      name: "Reviewer",
      description: "",
      prompt: "p",
      enabled: true,
      model: { provider: "openai", model: "gpt-x", reasoning: "low" },
      access: "readonly",
    },
  ]);
  const without = sync.buildGatewaySettingsSyncPayload(settings.normalizeSettings({}));
  assert.equal(without.rolesRevision, null);
  assert.deepEqual(without.roles, []);
});

test("a role edit sends the table with the revision it was made on; other edits send neither", () => {
  const prev = settings.normalizeSettings({ roles: [role], rolesRevision: 9 });
  const next = { ...prev, roles: [{ ...role, enabled: false }] };
  const update = sync.buildGatewaySettingsSyncUpdatePayload(prev, next);
  assert.equal(update.rolesRevision, 9);
  assert.equal(update.roles[0].enabled, false);
  const themeOnly = sync.buildGatewaySettingsSyncUpdatePayload(prev, { ...prev, theme: "dark" });
  assert.equal("roles" in themeOnly, false);
  assert.equal("rolesRevision" in themeOnly, false);
});

test("applying takes the roles and the revision; null clears them, a missing key keeps them", () => {
  const current = settings.normalizeSettings({ roles: [role], rolesRevision: 2 });
  const applied = sync.applyGatewaySettingsSyncPayload(settings.normalizeSettings({}), {
    roles: sync.buildGatewaySettingsSyncPayload(current).roles,
    rolesRevision: 2,
  });
  assert.equal(applied.rolesRevision, 2);
  assert.deepEqual(applied.roles, current.roles);
  const kept = sync.applyGatewaySettingsSyncPayload(current, { theme: "dark" });
  assert.equal(kept.rolesRevision, 2);
  assert.deepEqual(kept.roles, current.roles);
  const cleared = sync.applyGatewaySettingsSyncPayload(current, { roles: [], rolesRevision: null });
  assert.equal("rolesRevision" in cleared, false);
  assert.deepEqual(cleared.roles, []);
  // A WebUI edit made on an older revision keeps that revision, so the desktop's write of it is
  // refused (409) instead of overwriting the newer table.
  const stale = sync.applyGatewaySettingsSyncPayload(
    settings.normalizeSettings({ roles: [role], rolesRevision: 5 }),
    { roles: [], rolesRevision: 4 },
  );
  assert.equal(stale.rolesRevision, 4);
});

test("roleDispatch (agent_roles) rides the snapshot; an update without it keeps it", () => {
  const desktop = settings.normalizeSettings({ roles: [role], rolesRevision: 3, roleDispatch: true });
  assert.equal(sync.buildGatewaySettingsSyncPayload(desktop).roleDispatch, true);
  assert.equal(
    sync.buildGatewaySettingsSyncPayload(settings.normalizeSettings({})).roleDispatch,
    false,
  );
  const empty = settings.normalizeSettings({});
  const web = sync.applyGatewaySettingsSyncPayload(empty, { rolesRevision: 3, roleDispatch: true });
  assert.equal(web.roleDispatch, true);
  // A WebUI role edit on the desktop does not carry it: the desktop keeps its own value.
  assert.equal(
    sync.applyGatewaySettingsSyncPayload(desktop, { roles: [], rolesRevision: 3 }).roleDispatch,
    true,
  );
  // The relay says false; a backend without roles has no role dispatch either.
  assert.equal(
    "roleDispatch" in sync.applyGatewaySettingsSyncPayload(web, { rolesRevision: 3, roleDispatch: false }),
    false,
  );
  assert.equal(
    "roleDispatch" in sync.applyGatewaySettingsSyncPayload(web, { roles: [], rolesRevision: null }),
    false,
  );
  assert.equal("roleDispatch" in sync.redactSettingsForWebStorage(desktop), false);
});

test("the browser's stored copy has no roles and no revision", () => {
  const redacted = sync.redactSettingsForWebStorage(
    settings.normalizeSettings({ roles: [role], rolesRevision: 7 }),
  );
  assert.deepEqual(redacted.roles, []);
  assert.equal("rolesRevision" in redacted, false);
});
