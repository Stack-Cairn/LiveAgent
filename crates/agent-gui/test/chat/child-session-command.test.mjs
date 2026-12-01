// /child: listed only when the host can start a child of the current conversation; running it
// clears the draft and calls the host.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const env = await createDomTestEnv();
const { buildComposerCommands, parseComposerCommandDraft, runComposerCommand } = env.loadModule(
  "@liveagent/ui/lib/chat/composerCommands.ts",
);
const catalog = [
  { name: "child", kind: "action", source: "builtin", description: "Start a child session" },
  { name: "compact", kind: "action", source: "builtin", description: "compact" },
];

function fixture(host) {
  const calls = [];
  const commands = buildComposerCommands({ host, catalog, skills: [] });
  const effects = {
    host,
    t: (key) => key,
    consumeDraft: () => calls.push(["consume"]),
    restoreDraft: () => calls.push(["restore"]),
    showPanel: (panel) => calls.push(["panel", panel]),
  };
  return {
    calls,
    commands,
    async run(text) {
      const parsed = parseComposerCommandDraft(text, commands);
      assert.ok(parsed);
      await runComposerCommand(parsed, effects);
    },
  };
}

test("/child is listed only when the host can start a child", () => {
  const without = fixture({ compact: () => {} });
  assert.deepEqual(
    without.commands.map((command) => command.name),
    ["compact"],
  );
  assert.equal(parseComposerCommandDraft("/child", without.commands), null);
  const withChild = fixture({ compact: () => {}, startChildConversation: () => {} });
  assert.deepEqual(
    withChild.commands.map((command) => command.name),
    ["child", "compact"],
  );
});

test("/child clears the draft and starts the child, ignoring arguments", async () => {
  const started = [];
  const f = fixture({ startChildConversation: async (...args) => started.push(args) });
  await f.run("/child");
  assert.deepEqual(f.calls, [["consume"]]);
  await f.run("/child some words");
  assert.deepEqual(started, [[], []]);
});

test("a failing start puts the draft back and reports the error", async () => {
  const f = fixture({
    startChildConversation: async () => {
      throw new Error("no parent session");
    },
  });
  await f.run("/child");
  assert.deepEqual(f.calls[0], ["consume"]);
  assert.deepEqual(f.calls[1], ["restore"]);
  assert.equal(f.calls[2][0], "panel");
  assert.equal(f.calls[2][1].type, "error");
  assert.match(f.calls[2][1].message, /no parent session/);
});

test("the desktop host passes the callback through only when given", () => {
  const loader = createTsModuleLoader();
  const { createGuiComposerCommandHost } = loader.loadModule(
    "src/pages/chat/composer/guiComposerCommandHost.ts",
  );
  const base = {
    t: (key) => key,
    getKBrainSessionId: () => "backend-1",
    getWorkdir: () => undefined,
    getRuntimeControls: () => ({}),
    sendTurn() {},
    compact: async () => ({ status: "compacted" }),
    getModelOptions: () => [],
    selectModel() {},
  };
  assert.equal(createGuiComposerCommandHost(base).startChildConversation, undefined);
  const start = () => {};
  const host = createGuiComposerCommandHost({ ...base, startChildConversation: start });
  assert.equal(host.startChildConversation, start);
  const withClient = createGuiComposerCommandHost({
    ...base,
    client: {},
    startChildConversation: start,
  });
  assert.equal(withClient.startChildConversation, start);
});

test("the desktop host registers the /child description in both locales", () => {
  const loader = createTsModuleLoader();
  loader.loadModule("src/pages/chat/composer/guiComposerCommandHost.ts");
  const { sharedMessage } = loader.loadModule("@liveagent/ui/i18n/hostTranslations.ts");
  for (const locale of ["zh-CN", "en-US"]) {
    assert.ok(sharedMessage("chat.commands.builtin.child.description", locale), locale);
  }
});
