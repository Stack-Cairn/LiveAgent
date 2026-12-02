// Session roles regression: a role the user picked must not silently vanish from the
// create request. When the backend no longer reports session_roles between the pick and the first
// send (another K-brain connected, a downgrade), createKBrainSessionFor drops the pick and creates
// the session without role_id (sessionRoles.ts kbrainCreateSessionParams). A picked read-only role
// then yields a writable session with no role and no message; the turn should fail instead, like a
// role K-brain refuses, so the user decides.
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

test("a picked role is not dropped silently when session_roles disappears before the first send", async () => {
  pending.setPendingRole("review-draft", "reviewer-readonly");
  const created = [];
  const client = {
    createSession: async (body) => {
      created.push(body);
      return { id: "kb-new" };
    },
    deleteSession: async () => {},
  };
  let outcome;
  try {
    await sessionRoles.createKBrainSessionFor(
      client,
      "review-draft",
      undefined,
      { cwd: "/w", model: { provider: "p", model: "m" }, messages: [] },
      { supported: async () => false },
    );
    outcome = "created";
  } catch {
    outcome = "rejected";
  }
  assert.equal(
    created.length,
    0,
    `a session was created without the picked role (${JSON.stringify(created[0])}), outcome ${outcome}`,
  );
  pending.setPendingRole("review-draft", null);
});
