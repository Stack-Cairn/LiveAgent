// Session roles are stored in K-brain only (session_roles): loaded with the settings, saved whole
// against the revision they were read at, reloaded after a refused save, and never requested
// from a backend without the capability.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const runtimeConnection = loader.loadModule("src/lib/kbrain/runtimeConnection.ts");
const roleStorage = loader.loadModule("src/lib/settings/roleStorage.ts");
const errors = loader.loadModule("src/lib/settings/errors.ts");
const { mergeBackendOwnedSettings } = loader.loadModule("src/lib/settings/backendOwnedMerge.ts");
const settingsModule = loader.loadModule("src/lib/settings/index.ts");
const { t } = loader.loadModule("@liveagent/ui/i18n/index.ts");

const BASE = "http://kbrain.test";
const wireRole = (id, extra = {}) => ({
  id,
  name: id,
  description: "",
  prompt: "",
  enabled: true,
  ...extra,
});

async function withBackend(handler, callback) {
  const requests = [];
  const originalFetch = globalThis.fetch;
  runtimeConnection.setKBrainRuntimeConnection({
    baseUrl: BASE,
    token: "",
    protocolVersion: "kbrain.agent.v1",
  });
  globalThis.fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    requests.push({ method: init.method ?? "GET", path: url.pathname, body });
    return handler(url.pathname, init.method ?? "GET", body);
  };
  try {
    return await callback(requests);
  } finally {
    globalThis.fetch = originalFetch;
    runtimeConnection.clearKBrainRuntimeConnection();
  }
}

const health = (capabilities) =>
  Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities });

test("roles load from K-brain with their revision when the backend has session_roles", async () => {
  await withBackend(
    (path) =>
      path === "/v1/health"
        ? health({ session_roles: 1 })
        : Response.json({ version: "kbrain.agent.v1", revision: 3, roles: [wireRole("r1")] }),
    async (requests) => {
      const loaded = await roleStorage.loadKBrainRoleSettings();
      assert.equal(loaded.rolesRevision, 3);
      assert.equal(loaded.roleDispatch, false, "no agent_roles: @ cannot name roles");
      assert.deepEqual(
        loaded.roles.map((role) => role.id),
        ["r1"],
      );
      assert.deepEqual(
        requests.map((request) => request.path),
        ["/v1/health", "/v1/roles"],
      );
    },
  );
});

test("a backend with agent_roles lets @ name roles", async () => {
  await withBackend(
    (path) =>
      path === "/v1/health"
        ? health({ session_roles: 1, agent_roles: 1 })
        : Response.json({ version: "kbrain.agent.v1", revision: 4, roles: [wireRole("r1")] }),
    async () => {
      const loaded = await roleStorage.loadKBrainRoleSettings();
      assert.equal(loaded.roleDispatch, true);
      assert.equal(settingsModule.normalizeSettings(loaded).roleDispatch, true);
    },
  );
});

test("role_avatar_icons decides whether a role write carries the avatar's icon", async () => {
  const iconRole = (id) => ({
    ...wireRole(id),
    avatar: { glyph: "R", color: "blue", icon: "shield" },
  });
  for (const icons of [true, false]) {
    await withBackend(
      (path, method, body) =>
        path === "/v1/health"
          ? health({ session_roles: 1, ...(icons ? { role_avatar_icons: 1 } : {}) })
          : Response.json({
              version: "kbrain.agent.v1",
              revision: method === "PUT" ? 6 : 5,
              roles: method === "PUT" ? body.roles : [],
            }),
      async (requests) => {
        const loaded = await roleStorage.loadKBrainRoleSettings();
        assert.equal(loaded.roleAvatarIcons, icons);
        const settings = settingsModule.normalizeSettings({
          ...loaded,
          roles: [iconRole(`icon-${icons}`)],
        });
        assert.equal(settings.roleAvatarIcons === true, icons);
        await roleStorage.saveKBrainRoleSettings(settings);
        const put = requests.find((request) => request.method === "PUT");
        assert.deepEqual(
          put.body.roles[0].avatar,
          icons ? { glyph: "R", color: "blue", icon: "shield" } : { glyph: "R", color: "blue" },
        );
      },
    );
  }
});

test("a backend without session_roles is never asked for roles", async () => {
  await withBackend(
    (path) => {
      assert.equal(path, "/v1/health");
      return health({ child_sessions: 1 });
    },
    async (requests) => {
      const loaded = await roleStorage.loadKBrainRoleSettings();
      assert.deepEqual(loaded, { roles: [], roleDispatch: false, roleAvatarIcons: false });
      assert.equal(requests.length, 1);
    },
  );
});

test("a failed role read leaves roles hidden instead of failing the settings load", async () => {
  await withBackend(
    (path) =>
      path === "/v1/health"
        ? health({ session_roles: 1 })
        : new Response("broken", { status: 500 }),
    async () => {
      assert.deepEqual(await roleStorage.loadKBrainRoleSettings(), {
        roles: [],
        roleDispatch: false,
        roleAvatarIcons: false,
      });
    },
  );
});

test("a save writes the whole table against the revision the edit was made on", async () => {
  const next = settingsModule.normalizeSettings({ roles: [wireRole("r1")], rolesRevision: 3 });
  await withBackend(
    (_path, method, body) => {
      assert.equal(method, "PUT");
      return Response.json({ revision: 4, roles: body.roles });
    },
    async (requests) => {
      const saved = await roleStorage.saveKBrainRoleSettings(next);
      assert.equal(saved.rolesRevision, 4);
      assert.equal(saved.conflict, undefined);
      assert.equal(requests[0].body.baseRevision, 3);
      assert.deepEqual(requests[0].body.roles, [wireRole("r1")]);
    },
  );
});

test("a stale revision reloads the table and reports the conflict; nothing is overwritten", async () => {
  const next = settingsModule.normalizeSettings({ roles: [wireRole("mine")], rolesRevision: 3 });
  await withBackend(
    (_path, method) =>
      method === "PUT"
        ? Response.json({ error: "role revision conflict" }, { status: 409 })
        : Response.json({ revision: 5, roles: [wireRole("theirs")] }),
    async (requests) => {
      const saved = await roleStorage.saveKBrainRoleSettings(next);
      assert.equal(saved.conflict, true);
      assert.equal(saved.rolesRevision, 5);
      assert.deepEqual(
        saved.roles.map((role) => role.id),
        ["theirs"],
      );
      assert.deepEqual(
        requests.map((request) => request.method),
        ["PUT", "GET"],
      );
    },
  );
  // The settings error names the conflict in the user's language.
  const message = errors.getSettingsErrorMessage(
    new errors.SettingsStorageError("roles_changed"),
    "fallback",
    "zh-CN",
    t,
  );
  assert.match(message, /职位已在别处修改/);
});

test("a refused table (validation) reloads K-brain's copy and returns the error", async () => {
  const next = settingsModule.normalizeSettings({ roles: [wireRole("bad")], rolesRevision: 3 });
  await withBackend(
    (_path, method) =>
      method === "PUT"
        ? Response.json({ error: "invalid role: name" }, { status: 400 })
        : Response.json({ revision: 3, roles: [] }),
    async () => {
      const saved = await roleStorage.saveKBrainRoleSettings(next);
      assert.equal(saved.conflict, undefined);
      assert.match(saved.error.message, /invalid role/);
      assert.deepEqual(saved.roles, []);
    },
  );
});

test("only a revision-carrying role edit is saved", () => {
  const before = settingsModule.normalizeSettings({ roles: [], rolesRevision: 1 });
  const after = settingsModule.normalizeSettings({ roles: [wireRole("r1")], rolesRevision: 1 });
  assert.equal(roleStorage.rolesChanged(before, after), true);
  assert.equal(roleStorage.rolesChanged(before, before), false);
  const unsupported = settingsModule.normalizeSettings({ roles: [wireRole("r1")] });
  assert.equal(roleStorage.rolesChanged(settingsModule.normalizeSettings({}), unsupported), false);
});

test("the saved table and revision merge back into the settings", () => {
  const current = settingsModule.normalizeSettings({ roles: [wireRole("old")], rolesRevision: 1 });
  const merged = mergeBackendOwnedSettings(
    current,
    { roles: settingsModule.normalizeSettings({ roles: [wireRole("new")] }).roles, rolesRevision: 2 },
    settingsModule.normalizeSettings,
  );
  assert.equal(merged.rolesRevision, 2);
  assert.deepEqual(
    merged.roles.map((role) => role.id),
    ["new"],
  );
  assert.equal(
    mergeBackendOwnedSettings(
      current,
      { roles: current.roles, rolesRevision: 1 },
      settingsModule.normalizeSettings,
    ),
    undefined,
  );
});
