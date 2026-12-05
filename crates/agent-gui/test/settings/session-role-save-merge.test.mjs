// Session roles: a role save's revision reaches the settings even when a later save is queued,
// a write refused although it used the writer's own latest revision is a real conflict (reported
// and read back), each writer (this window, a WebUI tab) only moves past its own writes, a failed
// role read is retried, and K-brain's limit error is explained.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const runtimeConnection = loader.loadModule("src/lib/kbrain/runtimeConnection.ts");
const roleStorage = loader.loadModule("src/lib/settings/roleStorage.ts");
const settingsModule = loader.loadModule("src/lib/settings/index.ts");
const errors = loader.loadModule("src/lib/settings/errors.ts");
const { mergeEarlierRoleSave } = loader.loadModule("src/lib/settings/backendOwnedMerge.ts");
const sync = loader.loadModule("@liveagent/ui/lib/settings/sync.ts");
const { updateRoles } = loader.loadModule("@liveagent/ui/lib/settings/roles.ts");
const { t } = loader.loadModule("@liveagent/ui/i18n/index.ts");

const wireRole = (id, enabled = true) => ({ id, name: id, description: "", prompt: "", enabled });

/** A K-brain /v1/roles keeping one table, refusing a stale baseRevision as K-brain does. */
function fakeKBrain({ health = { session_roles: 1 } } = {}) {
  const table = { revision: 3, roles: [wireRole("a"), wireRole("b")] };
  const requests = [];
  const backend = { table, requests, failRead: false };
  const originalFetch = globalThis.fetch;
  runtimeConnection.setKBrainRuntimeConnection({
    baseUrl: "http://kbrain.test",
    token: "",
    protocolVersion: "kbrain.agent.v1",
  });
  globalThis.fetch = async (input, init = {}) => {
    const path = new URL(String(input)).pathname;
    const method = init.method ?? "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ method, path, body });
    if (path === "/v1/health") {
      return Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities: health });
    }
    if (backend.failRead && method === "GET") return new Response("down", { status: 503 });
    if (method === "PUT") {
      if (body.baseRevision !== undefined && body.baseRevision !== table.revision) {
        return Response.json({ error: "role revision conflict" }, { status: 409 });
      }
      table.revision += 1;
      table.roles = body.roles;
    }
    return Response.json({ version: "kbrain.agent.v1", revision: table.revision, roles: table.roles });
  };
  backend.restore = () => {
    globalThis.fetch = originalFetch;
    runtimeConnection.clearKBrainRuntimeConnection();
  };
  return backend;
}

const toggle = (settings, id) =>
  updateRoles(
    settings,
    settings.roles.map((role) => (role.id === id ? { ...role, enabled: !role.enabled } : role)),
  );

test("a role save's revision is merged back even when another settings save is queued after it", () => {
  const sent = settingsModule.normalizeSettings({ roles: [wireRole("a", false)], rolesRevision: 3 });
  // The user changed the theme right after the role switch: that save is the latest one.
  const current = { ...sent, theme: "dark" };
  const result = { roles: sent.roles, rolesRevision: 4 };
  const merged = mergeEarlierRoleSave(current, result, sent.roles, settingsModule.normalizeSettings);
  assert.equal(merged.rolesRevision, 4);
  assert.equal(merged.theme, "dark", "the later edit is kept");
  // A later role edit is still pending: its rows stay, only the revision moves.
  const edited = toggle(current, "a");
  const kept = mergeEarlierRoleSave(edited, result, sent.roles, settingsModule.normalizeSettings);
  assert.equal(kept.rolesRevision, 4);
  assert.equal(kept.roles[0].enabled, true);
  // App.tsx takes the earlier save's role revision instead of dropping the result.
  const app = readFileSync(new URL("../../src/App.tsx", import.meta.url), "utf8");
  assert.match(
    app,
    /:\s*mergeEarlierRoleSave\(\s*settingsRef\.current,\s*persistResult,\s*next\.roles,/,
  );
});

test("a write refused with the writer's own latest revision is a real conflict, read back", async () => {
  const backend = fakeKBrain();
  try {
    const loaded = settingsModule.normalizeSettings({
      roles: [wireRole("a"), wireRole("b")],
      rolesRevision: 3,
    });
    const first = toggle(loaded, "a");
    assert.equal((await roleStorage.saveKBrainRoleSettings(first)).rolesRevision, 4);
    // Another window changes the table.
    backend.table.revision = 5;
    backend.table.roles = [wireRole("theirs")];
    const second = toggle(first, "b");
    const saved = await roleStorage.saveKBrainRoleSettings(second);
    assert.equal(saved.conflict, true);
    assert.equal(saved.rolesRevision, 5);
    assert.deepEqual(
      saved.roles.map((role) => role.id),
      ["theirs"],
    );
    assert.equal(backend.requests.at(-2).body.baseRevision, 4, "written past its own write");
    assert.equal(backend.requests.at(-1).method, "GET", "read back");
    const message = errors.getSettingsErrorMessage(
      new errors.SettingsStorageError("roles_changed"),
      "fallback",
      "zh-CN",
      t,
    );
    assert.match(message, /职位已在别处修改/);
  } finally {
    backend.restore();
  }
});

test("a WebUI tab moves past its own writes only, never past another writer's", async () => {
  const backend = fakeKBrain();
  try {
    const loaded = settingsModule.normalizeSettings({
      roles: [wireRole("a"), wireRole("b")],
      rolesRevision: 3,
    });
    // The tab's two edits, both sent before the first one's snapshot came back (base 3).
    const tab = sync.readGatewaySettingsRolesWriter({ rolesWriter: "tab-1" });
    assert.equal(tab, "webui:tab-1");
    const first = toggle(loaded, "a");
    assert.equal((await roleStorage.saveKBrainRoleSettings(first, tab)).conflict, undefined);
    const second = toggle(first, "b");
    assert.equal((await roleStorage.saveKBrainRoleSettings(second, tab)).conflict, undefined);
    assert.equal(backend.table.revision, 5);
    // This window wrote 5 → 6; another tab still on 5 was not part of it: refused.
    await roleStorage.saveKBrainRoleSettings({ ...toggle(second, "a"), rolesRevision: 5 });
    const other = sync.readGatewaySettingsRolesWriter({ rolesWriter: "tab-2" });
    const stale = await roleStorage.saveKBrainRoleSettings(
      { ...toggle(second, "b"), rolesRevision: 5 },
      other,
    );
    assert.equal(stale.conflict, true);
    // An edit whose writer is unknown is never moved.
    const unknown = await roleStorage.saveKBrainRoleSettings(
      { ...toggle(second, "b"), rolesRevision: 3 },
      null,
    );
    assert.equal(unknown.conflict, true);
    assert.equal(sync.readGatewaySettingsRolesWriter({ rolesWriter: " " }), null);
  } finally {
    backend.restore();
  }
});

test("the update a WebUI tab sends names it as the roles writer", () => {
  const prev = settingsModule.normalizeSettings({ roles: [wireRole("a")], rolesRevision: 2 });
  const next = toggle(prev, "a");
  const update = sync.buildGatewaySettingsSyncUpdatePayload(prev, next, { rolesWriter: "tab-9" });
  assert.equal(update.rolesWriter, "tab-9");
  assert.equal(update.rolesRevision, 2);
  const theme = sync.buildGatewaySettingsSyncUpdatePayload(prev, { ...prev, theme: "dark" }, {
    rolesWriter: "tab-9",
  });
  assert.equal("rolesWriter" in theme, false);
});

test("a failed role read is retried; nothing is read again after a good one", async () => {
  const backend = fakeKBrain();
  try {
    backend.failRead = true;
    assert.deepEqual(await roleStorage.loadKBrainRoleSettings(), {
      roles: [],
      roleDispatch: false,
      roleAvatarIcons: false,
    });
    assert.equal(await roleStorage.retryKBrainRoleSettings(), undefined, "still failing");
    backend.failRead = false;
    const retried = await roleStorage.retryKBrainRoleSettings();
    assert.equal(retried.rolesRevision, 3);
    const count = backend.requests.length;
    assert.equal(await roleStorage.retryKBrainRoleSettings(), undefined);
    assert.equal(backend.requests.length, count);
  } finally {
    backend.restore();
  }
});

test("K-brain's role limit error is explained with its own reason, not a count made here", () => {
  const reason = "invalid role: at most 128 roles are allowed";
  const message = errors.getSettingsErrorMessage(
    new errors.SettingsStorageError("save_failed", new Error(reason)),
    "fallback",
    "zh-CN",
    t,
  );
  assert.match(message, /职位数已达上限/);
  assert.match(message, /当前版本不认识/);
  assert.ok(message.includes(reason));
  const other = errors.getSettingsErrorMessage(
    new errors.SettingsStorageError("save_failed", new Error("invalid role: name")),
    "fallback",
    "zh-CN",
    t,
  );
  assert.equal(other, "invalid role: name");
});
