// Session roles regression: two role edits made one after the other before the first
// save returned (two enable switches clicked in a row) must both be saved. App.tsx queues each
// save with the `next` settings captured at the edit (queueSettingsSave → persistSettings), so the
// second save still carries the revision the table had before the first save; the first save's
// new revision only reaches the settings after it returns (and not at all when a later save is
// queued, App.tsx saveSequence guard). The second PUT is then refused as stale (409), the table is
// read back without the second edit, and the user sees "changed elsewhere" for their own click.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const runtimeConnection = loader.loadModule("src/lib/kbrain/runtimeConnection.ts");
const roleStorage = loader.loadModule("src/lib/settings/roleStorage.ts");
const settingsModule = loader.loadModule("src/lib/settings/index.ts");
const { updateRoles } = loader.loadModule("@liveagent/ui/lib/settings/roles.ts");

const wireRole = (id, enabled = true) => ({ id, name: id, description: "", prompt: "", enabled });

/** A K-brain /v1/roles that keeps one table and refuses a stale baseRevision, as K-brain does. */
function fakeKBrain() {
  const table = { revision: 3, roles: [wireRole("a"), wireRole("b")] };
  const originalFetch = globalThis.fetch;
  runtimeConnection.setKBrainRuntimeConnection({
    baseUrl: "http://kbrain.test",
    token: "",
    protocolVersion: "kbrain.agent.v1",
  });
  globalThis.fetch = async (_input, init = {}) => {
    const method = init.method ?? "GET";
    if (method === "PUT") {
      const body = JSON.parse(init.body);
      if (body.baseRevision !== undefined && body.baseRevision !== table.revision) {
        return Response.json({ error: "role revision conflict" }, { status: 409 });
      }
      table.revision += 1;
      table.roles = body.roles;
    }
    return Response.json({ version: "kbrain.agent.v1", revision: table.revision, roles: table.roles });
  };
  return {
    table,
    restore() {
      globalThis.fetch = originalFetch;
      runtimeConnection.clearKBrainRuntimeConnection();
    },
  };
}

const toggle = (settings, id) =>
  updateRoles(
    settings,
    settings.roles.map((role) => (role.id === id ? { ...role, enabled: !role.enabled } : role)),
  );

test("two enable switches clicked in a row are both saved, without a conflict", async () => {
  const backend = fakeKBrain();
  try {
    const loaded = settingsModule.normalizeSettings({
      roles: [wireRole("a"), wireRole("b")],
      rolesRevision: 3,
    });
    // RolesSection.toggle twice, before the first save answered: both edits derive from the
    // in-memory settings, whose rolesRevision is still 3.
    const first = toggle(loaded, "a");
    const second = toggle(first, "b");
    // The save chain runs them in order (App.tsx saveChainRef), each with its own `next`.
    const saved1 = await roleStorage.saveKBrainRoleSettings(first);
    const saved2 = await roleStorage.saveKBrainRoleSettings(second);
    assert.equal(saved1.conflict, undefined);
    assert.equal(saved2.conflict, undefined, "the second click is reported as a change made elsewhere");
    assert.deepEqual(
      backend.table.roles.map((role) => [role.id, role.enabled]),
      [
        ["a", false],
        ["b", false],
      ],
      "K-brain must end with both switches off",
    );
  } finally {
    backend.restore();
  }
});
