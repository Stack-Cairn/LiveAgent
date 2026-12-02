// The first message of a child session the model started arrives with
// liveAgentDelegatedTask (desktop history and the Gateway's direct K-brain history alike);
// the WebUI keeps the mark on the entry and the transcript row, so it renders as the task
// handed over by the parent instead of a user bubble.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader({ rootDir: fileURLToPath(new URL("../", import.meta.url)) });
const { parseHistoryMessagesJson } = loader.loadModule("src/lib/chatUi.ts");

test("the delegated task keeps its mark; other user messages do not get one", () => {
  const entries = parseHistoryMessagesJson(
    JSON.stringify([
      { id: "t1", role: "user", content: "Find the typos", liveAgentDelegatedTask: true },
      { id: "a1", role: "assistant", content: [{ type: "text", text: "Found two." }] },
      { id: "u2", role: "user", content: "thanks" },
    ]),
  );
  const users = entries.filter((entry) => entry.kind === "user");
  assert.equal(users.length, 2);
  assert.equal(users[0].delegatedTask, true);
  assert.equal(users[0].backgroundNotice, undefined);
  assert.equal(users[1].delegatedTask, undefined);
});
