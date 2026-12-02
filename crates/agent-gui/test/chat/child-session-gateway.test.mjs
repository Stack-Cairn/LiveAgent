// Child sessions started from the WebUI: the desktop records the parent of a request that
// carries ChatRequest.parent_conversation_id before the first turn creates the K-brain session,
// and refuses it with child_sessions_unsupported when the backend has no child_sessions.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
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
const relations = loader.loadModule("src/lib/kbrain/childSessionRelations.ts");
const gatewayChild = loader.loadModule("src/pages/chat/gateway/gatewayChildConversation.ts");

const noSession = () => undefined;

test("a WebUI request with a parent records the relation for the new conversation", async () => {
  try {
    const result = await gatewayChild.prepareGatewayChildConversation(
      " remote-child ",
      " remote-parent ",
      { readSupported: async () => true, sessionIdFor: noSession },
    );
    assert.equal(result, "recorded");
    assert.deepEqual(relations.childConversationRelation("remote-child"), {
      parentId: "remote-parent",
      origin: "user",
    });
  } finally {
    relations.clearChildConversation("remote-child");
  }
});

test("a backend without child_sessions refuses the request and records nothing", async () => {
  const recorded = [];
  const result = await gatewayChild.prepareGatewayChildConversation("child", "parent", {
    readSupported: async () => false,
    sessionIdFor: noSession,
    record: (...args) => recorded.push(args),
  });
  assert.equal(result, "unsupported");
  assert.deepEqual(recorded, []);
  assert.equal(
    gatewayChild.GATEWAY_CHILD_SESSIONS_UNSUPPORTED,
    "child_sessions_unsupported",
  );
});

test("requests without a parent, or for a conversation that has a session, are untouched", async () => {
  let reads = 0;
  const deps = {
    readSupported: async () => {
      reads += 1;
      return true;
    },
    record: () => assert.fail("nothing to record"),
  };
  for (const parent of [undefined, "", "  ", "same"]) {
    assert.equal(
      await gatewayChild.prepareGatewayChildConversation("same", parent, {
        ...deps,
        sessionIdFor: noSession,
      }),
      "none",
    );
  }
  // The session already exists: its parent can no longer change.
  assert.equal(
    await gatewayChild.prepareGatewayChildConversation("existing", "parent", {
      ...deps,
      sessionIdFor: () => "session-existing",
    }),
    "none",
  );
  assert.equal(reads, 0);
});

test("a failed capability read is a runtime error, not a refusal", async () => {
  await assert.rejects(
    gatewayChild.prepareGatewayChildConversation("child", "parent", {
      readSupported: async () => {
        throw new Error("health down");
      },
      sessionIdFor: noSession,
    }),
    /health down/,
  );
});

test("the bridge prepares the child before sending and refuses through failClaimedRequest", () => {
  const source = readFileSync(
    new URL("../../src/pages/chat/gateway/useGatewayBridgeListeners.ts", import.meta.url),
    "utf8",
  );
  const prepare = source.indexOf("prepareGatewayChildConversation(");
  const send = source.indexOf("latestParamsRef.current.sendActionRef.current(");
  assert.ok(prepare > 0 && prepare < send, "the relation is recorded before the send action");
  assert.match(source, /payload\.parentConversationId/);
  const refusal = source.slice(prepare, send);
  assert.match(refusal, /child === "unsupported"/);
  assert.match(refusal, /failClaimedRequest\(\s*requestId,\s*resolvedConversationId,/);
  assert.match(refusal, /GATEWAY_CHILD_SESSIONS_UNSUPPORTED,/);
});

test("roles a WebUI request names go into the draft of both send paths, checked at the run", () => {
  for (const file of ["gateway/useGatewayBridgeListeners.ts", "queue/useChatTurnQueue.ts"]) {
    const source = readFileSync(new URL(`../../src/pages/chat/${file}`, import.meta.url), "utf8");
    assert.match(
      source,
      /createTextComposerDraft\([\s\S]{0,260}?\),\s*payload\.referencedRoles,\s*\)/,
      file,
    );
  }
  // The draft only carries IDs; the run keeps enabled roles of the desktop's own table.
  const { createTextComposerDraft } = loader.loadModule("@liveagent/ui/lib/chat/composerDraft.ts");
  const draft = createTextComposerDraft("@Ideas go", [], [{ id: "idea" }, { id: "x y" }]);
  assert.deepEqual(draft.roleMentions, [{ id: "idea", name: "idea" }]);
});
