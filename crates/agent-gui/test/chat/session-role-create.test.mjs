// Session roles (capability session_roles) when the first turn creates the K-brain session: the
// role picked in the new conversation goes with the create request, a backend without roles
// fails the turn instead of creating a session without the pick, the echo must name the role
// (else the session is rolled back), a refused role stays picked for the user to change, and
// summaries carry the session's role snapshot.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const storage = new Map();
globalThis.localStorage = {
  getItem: (key) => (storage.has(key) ? storage.get(key) : null),
  setItem: (key, value) => storage.set(key, String(value)),
  removeItem: (key) => storage.delete(key),
  key: (index) => [...storage.keys()][index] ?? null,
  get length() {
    return storage.size;
  },
};

const loader = createTsModuleLoader();
const pending = loader.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");
const sessionRoles = loader.loadModule("src/lib/kbrain/sessionRoles.ts");
const mapping = loader.loadModule("src/lib/kbrain/mapping.ts");
const { createKBrainClient } = loader.loadModule("src/lib/kbrain/client.ts");
const gatewayChild = loader.loadModule("src/pages/chat/gateway/gatewayChildConversation.ts");

const input = { cwd: "/w", model: { provider: "p", model: "m" }, messages: [] };

function fakeClient(answer) {
  const calls = { created: [], deleted: [] };
  return {
    calls,
    createSession: async (body) => {
      calls.created.push(body);
      return answer(body);
    },
    deleteSession: async (id) => {
      calls.deleted.push(id);
    },
  };
}

test("the first turn creates the session with the picked role and keeps it", async () => {
  pending.setPendingRole("new-1", "role-1");
  const client = fakeClient((body) => ({ id: "kb-1", role: { id: body.role_id, name: "R" } }));
  const created = await sessionRoles.createKBrainSessionFor(client, "new-1", undefined, input, {
    supported: async () => true,
  });
  assert.equal(created.id, "kb-1");
  assert.equal(client.calls.created[0].role_id, "role-1");
  assert.equal(client.calls.created[0].cwd, "/w");
  assert.deepEqual(client.calls.deleted, []);
  // The pick stays until the session's summary carries the role (the composer clears it then).
  assert.equal(pending.pendingRoleId("new-1"), "role-1");
  pending.setPendingRole("new-1", null);
});

test("without a pick the request has no role_id; a pick without session_roles fails the turn", async () => {
  const client = fakeClient(() => ({ id: "kb-2" }));
  await sessionRoles.createKBrainSessionFor(client, "plain", undefined, input, {
    supported: async () => {
      throw new Error("no capability read without a pick");
    },
  });
  assert.equal("role_id" in client.calls.created[0], false);

  pending.setPendingRole("old-backend", "role-1");
  await assert.rejects(
    sessionRoles.createKBrainSessionFor(client, "old-backend", undefined, input, {
      supported: async () => false,
    }),
    /backend has no session roles/,
  );
  assert.equal(client.calls.created.length, 1, "no session without the picked role");
  assert.equal(pending.pendingRoleId("old-backend"), "role-1", "the pick stays");
  pending.setPendingRole("old-backend", null);
});

test("a session whose rollback fails is not attached and the error says it is left behind", async () => {
  pending.setPendingRole("new-6", "role-1");
  const client = {
    createSession: async () => ({ id: "kb-6" }),
    deleteSession: async () => {
      throw new Error("K-brain is down");
    },
  };
  await assert.rejects(
    sessionRoles.createKBrainSessionFor(client, "new-6", undefined, input, {
      supported: async () => true,
    }),
    /deleting it failed: session kb-6 is left in K-brain/,
  );
  assert.equal(mapping.getKBrainSessionId("new-6"), undefined);
  assert.equal(pending.pendingRoleId("new-6"), "role-1");
  pending.setPendingRole("new-6", null);
});

test("before the first turn an unusable pick is named; a usable one or none passes", async () => {
  const roles = [
    { id: "on", name: "Writer", description: "", prompt: "", enabled: true },
    { id: "off", name: "Paused", description: "", prompt: "", enabled: false },
  ];
  pending.publishComposerRoles({ supported: true, roles, canChoose: () => true });
  const supported = async () => true;
  assert.equal(await sessionRoles.sessionRoleProblem("p-none", "zh-CN", { supported }), null);
  pending.setPendingRole("p-on", "on");
  assert.equal(await sessionRoles.sessionRoleProblem("p-on", "zh-CN", { supported }), null);
  pending.setPendingRole("p-off", "off");
  assert.match(
    await sessionRoles.sessionRoleProblem("p-off", "zh-CN", { supported }),
    /职位“Paused”现在不可用/,
  );
  pending.setPendingRole("p-gone", "gone");
  assert.match(await sessionRoles.sessionRoleProblem("p-gone", "en-US", { supported }), /“gone”/);
  // The backend lost roles since the settings loaded.
  assert.match(
    await sessionRoles.sessionRoleProblem("p-on", "en-US", { supported: async () => false }),
    /cannot be used now/,
  );
  // A WebUI request: refused unsent, and the desktop's copy of the pick is dropped.
  gatewayChild.prepareGatewayConversationRole("web-off", "off", () => undefined);
  const reason = await gatewayChild.gatewayConversationRoleProblem("web-off", "off", (id, locale) =>
    sessionRoles.sessionRoleProblem(id, locale, { supported }),
  );
  assert.match(reason, /Paused/);
  assert.equal(pending.pendingRoleId("web-off"), undefined);
  assert.equal(await gatewayChild.gatewayConversationRoleProblem("web-x", undefined), null);
  for (const id of ["p-on", "p-off", "p-gone"]) pending.setPendingRole(id, null);
  pending.publishComposerRoles({ supported: false, roles: [], canChoose: () => false });
});

test("a session created without the role is deleted and the turn fails", async () => {
  pending.setPendingRole("new-3", "role-1");
  for (const role of [undefined, { id: "other", name: "Other" }, "role-1"]) {
    const client = fakeClient(() => ({ id: "kb-3", role }));
    await assert.rejects(
      sessionRoles.createKBrainSessionFor(client, "new-3", undefined, input, {
        supported: async () => true,
      }),
      /did not create the session with the role role-1/,
    );
    assert.deepEqual(client.calls.deleted, ["kb-3"]);
  }
  // The pick stays, so the next send tries the role again.
  assert.equal(pending.pendingRoleId("new-3"), "role-1");
  pending.setPendingRole("new-3", null);
});

test("a role K-brain refuses (deleted or disabled) fails the turn and stays picked", async () => {
  pending.setPendingRole("new-4", "role-gone");
  const client = {
    createSession: async () => {
      throw Object.assign(new Error('role "role-gone" is disabled'), { status: 400 });
    },
    deleteSession: async () => {},
  };
  await assert.rejects(
    sessionRoles.createKBrainSessionFor(client, "new-4", undefined, input, {
      supported: async () => true,
    }),
    /role role-gone is no longer available/,
  );
  // Not dropped silently: the user removes the role or picks another before sending again.
  assert.equal(pending.pendingRoleId("new-4"), "role-gone");
  pending.setPendingRole("new-4", null);

  // Other failures leave the pick alone.
  pending.setPendingRole("new-5", "role-1");
  const failing = {
    createSession: async () => {
      throw Object.assign(new Error("the role table could not be read"), { status: 500 });
    },
    deleteSession: async () => {},
  };
  await assert.rejects(
    sessionRoles.createKBrainSessionFor(failing, "new-5", undefined, input, {
      supported: async () => true,
    }),
    /could not be read/,
  );
  assert.equal(pending.pendingRoleId("new-5"), "role-1");
  pending.setPendingRole("new-5", null);
});

test("role_id reaches K-brain only when the backend advertises session_roles", async () => {
  for (const capabilities of [{ session_roles: 1 }, { child_sessions: 1 }, null]) {
    let body;
    const client = createKBrainClient({
      baseUrl: "http://fixture.test",
      fetch: async (url, init = {}) => {
        const path = new URL(url).pathname;
        if (path === "/v1/health") {
          if (!capabilities) return new Response("down", { status: 503 });
          return Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities });
        }
        body = JSON.parse(init.body);
        return Response.json({ id: "created", ...body });
      },
    });
    await client.createSession({ model: { provider: "p", model: "m" }, role_id: "role-1" });
    const label = `capabilities=${JSON.stringify(capabilities)}`;
    if (capabilities?.session_roles === 1) assert.equal(body.role_id, "role-1", label);
    else assert.equal("role_id" in body, false, label);
  }
});

test("a conversation takes a role until it has a K-brain session", () => {
  storage.clear();
  assert.equal(sessionRoles.canChooseSessionRole("draft"), true);
  mapping.setKBrainSessionId("sent", "kb-sent");
  assert.equal(sessionRoles.canChooseSessionRole("sent"), false);
});

test("a WebUI request's role waits for the first turn; an existing session ignores it", () => {
  gatewayChild.prepareGatewayConversationRole("web-new", " role-1 ", () => undefined);
  assert.equal(pending.pendingRoleId("web-new"), "role-1");
  gatewayChild.prepareGatewayConversationRole("web-old", "role-1", () => "kb-old");
  assert.equal(pending.pendingRoleId("web-old"), undefined);
  gatewayChild.prepareGatewayConversationRole("web-none", "", () => undefined);
  assert.equal(pending.pendingRoleId("web-none"), undefined);
  pending.setPendingRole("web-new", null);
});

test("summaries carry the session's role snapshot; none without the backend's field", () => {
  const history = loader.loadModule("src/lib/kbrain/history.ts");
  const session = (overrides) => ({
    id: "kb-r",
    model: { provider: "p", model: "m" },
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    message_count: 1,
    last_seq: 1,
    ...overrides,
  });
  const withRole = history.summaryForSession(
    session({
      role: { id: "role-1", name: "Reviewer", avatar: { glyph: "🧐", color: "teal" }, access: "readonly" },
    }),
    "local-r",
  );
  assert.deepEqual(withRole.role, {
    id: "role-1",
    name: "Reviewer",
    avatar: { glyph: "🧐", color: "teal" },
    access: "readonly",
  });
  const plain = history.summaryForSession(session({}), "local-p");
  assert.equal("role" in plain, false);
  // The model is the session's own (a role with a model set it at creation).
  assert.equal(withRole.model, "m");
});
