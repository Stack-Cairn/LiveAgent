// Child sessions (capability child_sessions): the first turn of a child conversation creates
// its K-brain session under the parent, older backends get no parent fields, a wrong echo
// rolls the session back, and the entry needs a parent that already has a K-brain session.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";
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
const relations = loader.loadModule("src/lib/kbrain/childSessionRelations.ts");
const childSessions = loader.loadModule("src/lib/kbrain/childSessions.ts");
const { createKBrainClient } = loader.loadModule("src/lib/kbrain/client.ts");

test("a recorded child carries its parent's K-brain session in the create request", () => {
  relations.recordChildConversation("child", "parent");
  try {
    const params = childSessions.kbrainChildSessionParams("child", undefined, (id) =>
      id === "parent" ? " session-parent " : undefined,
    );
    assert.deepEqual(params, { parent_session_id: "session-parent", origin: "user" });
    assert.deepEqual(relations.childConversationRelation("child"), {
      parentId: "parent",
      origin: "user",
    });
  } finally {
    relations.clearChildConversation("child");
  }
  assert.equal(relations.childConversationRelation("child"), undefined);
  assert.deepEqual(childSessions.kbrainChildSessionParams("child", undefined, () => "s"), {});
});

test("a child whose parent has no K-brain session is refused instead of created top level", () => {
  relations.recordChildConversation("child", "parent");
  try {
    assert.throws(
      () => childSessions.kbrainChildSessionParams("child", undefined, () => undefined),
      /parent conversation has no K-brain session/,
    );
  } finally {
    relations.clearChildConversation("child");
  }
});

test("a conversation cannot be its own parent", () => {
  relations.recordChildConversation("same", "same");
  assert.equal(relations.childConversationRelation("same"), undefined);
});

test("parent fields reach K-brain only when the backend advertises child_sessions", async () => {
  for (const capabilities of [{ child_sessions: 1 }, {}, null]) {
    let body;
    const client = createKBrainClient({
      baseUrl: "http://fixture.test",
      fetch: async (url, init = {}) => {
        const path = new URL(url).pathname;
        if (path === "/v1/health") {
          if (!capabilities) return new Response("down", { status: 503 });
          return Response.json({ status: "ok", version: "kbrain.agent.v1", capabilities });
        }
        if (path === "/v1/sessions" && init.method === "POST") {
          body = JSON.parse(init.body);
          return Response.json({ id: "created", ...body });
        }
        throw new Error(`unexpected ${path}`);
      },
    });
    await client.createSession({
      cwd: "/w",
      model: { provider: "p", model: "m" },
      parent_session_id: "session-parent",
      origin: "user",
    });
    const label = `capabilities=${JSON.stringify(capabilities)}`;
    if (capabilities?.child_sessions === 1) {
      assert.equal(body.parent_session_id, "session-parent", label);
      assert.equal(body.origin, "user", label);
    } else {
      assert.equal("parent_session_id" in body, false, label);
      assert.equal("origin" in body, false, label);
      assert.equal(body.cwd, "/w", label);
    }
  }
});

test("a create request without parent fields does not read capabilities", async () => {
  const paths = [];
  const client = createKBrainClient({
    baseUrl: "http://fixture.test",
    fetch: async (url, init = {}) => {
      paths.push(new URL(url).pathname);
      return Response.json({ id: "created", ...JSON.parse(init.body) });
    },
  });
  await client.createSession({ model: { provider: "p", model: "m" } });
  assert.deepEqual(paths, ["/v1/sessions"]);
});

test("a mismatched echo deletes the new session and fails the turn", async () => {
  const deleted = [];
  const client = { deleteSession: async (id) => deleted.push(id) };
  const sent = { parent_session_id: "session-parent", origin: "user" };
  await assert.rejects(
    childSessions.verifyKBrainChildSession(client, sent, {
      id: "created",
      parent_session_id: "someone-else",
    }),
    /did not create the child session/,
  );
  assert.deepEqual(deleted, ["created"]);

  // A failing delete still reports the mismatch.
  await assert.rejects(
    childSessions.verifyKBrainChildSession(
      { deleteSession: async () => Promise.reject(new Error("offline")) },
      sent,
      { id: "created" },
    ),
    /did not create the child session/,
  );

  await childSessions.verifyKBrainChildSession(client, sent, {
    id: "ok",
    parent_session_id: "session-parent",
  });
  await childSessions.verifyKBrainChildSession(client, {}, { id: "top-level" });
  assert.deepEqual(deleted, ["created"]);
});

test("the turn creates the session with the parent fields and checks the echo", () => {
  // runKBrainTurn needs a full backend fixture; this only asserts the wiring exists. The
  // parent and the role go through one create function (sessionRoles.ts) since phase 4.
  const turn = readFileSync(new URL("../../src/lib/kbrain/turn.ts", import.meta.url), "utf8");
  assert.match(turn, /await createKBrainSessionFor\(client, params\.conversationId, baseUrl, \{/);
  const create = turn.indexOf("createKBrainSessionFor(client");
  assert.ok(create > 0 && create < turn.indexOf("setKBrainSessionId(params.conversationId"));
  const roles = readFileSync(
    new URL("../../src/lib/kbrain/sessionRoles.ts", import.meta.url),
    "utf8",
  );
  assert.match(roles, /kbrainChildSessionParams\(conversationId, baseUrl\)/);
  assert.match(roles, /await verifyKBrainChildSession\(client, sent, created\)/);
});

test("session summaries map the parent back to its local conversation", () => {
  const history = loader.loadModule("src/lib/kbrain/history.ts");
  const mapping = loader.loadModule("src/lib/kbrain/mapping.ts");
  storage.clear();
  mapping.setKBrainSessionId("local-parent", "session-parent");
  const session = (overrides) => ({
    id: "session-child",
    model: { provider: "p", model: "m" },
    created_at: "2026-12-01T00:00:00Z",
    updated_at: "2026-12-01T00:00:00Z",
    message_count: 1,
    last_seq: 1,
    ...overrides,
  });
  const child = history.summaryForSession(
    session({ parent_session_id: "session-parent", origin: "user", depth: 1 }),
    "local-child",
  );
  assert.equal(child.parentId, "local-parent");
  assert.equal(child.origin, "user");
  assert.equal(child.depth, 1);
  const unmapped = history.summaryForSession(
    session({ parent_session_id: "session-unknown", origin: "user", depth: 1 }),
    "local-child",
  );
  assert.equal("parentId" in unmapped, false);
  const top = history.summaryForSession(session({}), "local-top");
  assert.equal("parentId" in top, false);
  assert.equal("origin" in top, false);
  assert.equal("depth" in top, false);
});

// ---- useChildConversations ----

async function mountChildConversations(overrides = {}) {
  const env = await createDomTestEnv();
  const { useChildConversations } = env.loadModule(
    "src/pages/chat/conversations/useChildConversations.ts",
  );
  const envRelations = env.loadModule("src/lib/kbrain/childSessionRelations.ts");
  const sidebar = new Map();
  const row = (id, extra = {}) => ({
    id,
    title: id,
    providerId: "p",
    model: "m",
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  });
  const conversations = new Map([
    ["parent", row("parent", { cwd: "/w" })],
    ["unsent", row("unsent")],
    ["grandchild", row("grandchild", { parentId: "child", depth: 2 })],
  ]);
  const withSession = new Set(["parent", "grandchild"]);
  let next = 0;
  const state = { api: null, current: "parent", busy: new Set(), focused: 0 };
  function Probe() {
    state.api = useChildConversations({
      supported: overrides.supported ?? true,
      startNewConversation: () => {
        next += 1;
        return `new-${next}`;
      },
      findConversation: (id) => conversations.get(id) ?? sidebar.get(id),
      upsertPendingItem: (item) => sidebar.set(item.id, item),
      removePendingItem: (id) => sidebar.delete(id),
      pendingTitle: "New chat",
      focusComposer: () => {
        state.focused += 1;
      },
      currentConversationId: state.current,
      isConversationBusy: (id) => state.busy.has(id),
      hasKBrainSession: (id) => withSession.has(id),
    });
    return null;
  }
  const host = document.createElement("div");
  document.body.append(host);
  const root = env.createRoot(host);
  const render = () => env.act(async () => root.render(env.React.createElement(Probe)));
  await render();
  return { env, root, render, state, sidebar, conversations, relations: envRelations };
}

test("canStart needs the capability, a K-brain session, a free level and a saved row", async () => {
  const probe = await mountChildConversations();
  try {
    const { api } = probe.state;
    assert.equal(api.canStart(probe.conversations.get("parent")), true);
    assert.equal(api.canStart(probe.conversations.get("unsent")), false, "no K-brain session");
    assert.equal(api.canStart(probe.conversations.get("grandchild")), false, "third level");
    assert.equal(api.canStart({ ...probe.conversations.get("parent"), isPending: true }), false);
    assert.equal(api.start("unsent"), undefined);
    assert.equal(probe.sidebar.size, 0);
  } finally {
    await probe.env.act(async () => probe.root.unmount());
    probe.env.cleanup();
  }
  const unsupported = await mountChildConversations({ supported: false });
  try {
    assert.equal(unsupported.state.api.canStart(unsupported.conversations.get("parent")), false);
  } finally {
    await unsupported.env.act(async () => unsupported.root.unmount());
    unsupported.env.cleanup();
  }
});

test("start records the relation, shows a pending row under the parent and focuses the composer", async () => {
  const probe = await mountChildConversations();
  try {
    const id = probe.state.api.start("parent");
    assert.equal(id, "new-1");
    assert.deepEqual(probe.relations.childConversationRelation(id), {
      parentId: "parent",
      origin: "user",
    });
    const row = probe.sidebar.get(id);
    assert.equal(row.parentId, "parent");
    assert.equal(row.isPending, true);
    assert.equal(row.cwd, "/w");
    assert.equal(row.title, "New chat");
    assert.equal(probe.state.focused, 1);
  } finally {
    await probe.env.act(async () => probe.root.unmount());
    probe.env.cleanup();
  }
});

test("leaving an unsent child drops its relation and pending row; a sending one stays", async () => {
  const probe = await mountChildConversations();
  try {
    const unsent = probe.state.api.start("parent");
    probe.state.current = unsent;
    await probe.render();
    probe.state.current = "parent";
    await probe.render();
    assert.equal(probe.sidebar.has(unsent), false);
    assert.equal(probe.relations.childConversationRelation(unsent), undefined);

    const sending = probe.state.api.start("parent");
    probe.state.current = sending;
    await probe.render();
    probe.state.busy.add(sending);
    probe.state.current = "parent";
    await probe.render();
    assert.equal(probe.sidebar.has(sending), true);
    assert.equal(probe.relations.childConversationRelation(sending)?.parentId, "parent");
    probe.relations.clearChildConversation(sending);
  } finally {
    await probe.env.act(async () => probe.root.unmount());
    probe.env.cleanup();
  }
});
