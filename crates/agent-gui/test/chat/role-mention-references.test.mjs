// Role mentions (K-brain agent_roles): the [role: Name](role:<id>) token, its escaping and parsing,
// normalizing to K-brain's limits, the plain-text projection, and which mentions a send carries:
// only structured ones of enabled roles, never role tokens found in text.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const refs = loader.loadModule("@liveagent/ui/lib/chat/mentionReferences.ts");
const { buildUserMessageDisplayText, tokenizeUserMessage } = loader.loadModule(
  "@liveagent/ui/lib/chat/userMessageText.ts",
);
const { createTextComposerDraft, buildTextFromComposerDraft } = loader.loadModule(
  "@liveagent/ui/lib/chat/composerDraft.ts",
);
const store = loader.loadModule("@liveagent/ui/lib/chat/composerRoles.ts");
const { usableRoleMentions } = loader.loadModule("@liveagent/ui/lib/chat/useRoleMentions.ts");

test("the token round-trips and escapes brackets in the name", () => {
  const token = refs.formatRoleMentionToken({ id: "backend-lead", name: "Back]end (lead)" });
  assert.equal(token, "[role: Back\\]end (lead)](role:backend-lead)");
  // A message that named the role (its record lists it) shows the chip.
  const [segment] = tokenizeUserMessage(token, [], { namedRoleIds: ["backend-lead"] });
  assert.deepEqual(segment, {
    type: "role",
    reference: { id: "backend-lead", name: "Back]end (lead)" },
  });
  assert.deepEqual(refs.parseMarkdownRoleMentionReference("role: 点子王", "role:idea_1"), {
    id: "idea_1",
    name: "点子王",
  });
  assert.equal(refs.parseMarkdownRoleMentionReference("role: x", "role:bad id"), null);
  assert.equal(refs.parseMarkdownRoleMentionReference("conversation: x", "role:ok"), null);
});

test("names are cleaned and fall back to the ID; invalid IDs are refused", () => {
  assert.deepEqual(refs.createRoleMentionReference({ id: "r1", name: " A​\tB \n" }), {
    id: "r1",
    name: "A B",
  });
  assert.deepEqual(refs.createRoleMentionReference({ id: "r1" }), { id: "r1", name: "r1" });
  assert.equal(refs.createRoleMentionReference({ id: "x".repeat(65), name: "n" }), null);
  assert.equal(refs.createRoleMentionReference({ id: "a/b", name: "n" }), null);
  assert.equal(refs.createRoleMentionReference({ id: 3, name: "n" }), null);
  assert.equal([...refs.createRoleMentionReference({ id: "r", name: "长".repeat(60) }).name].length, 40);
});

test("normalizing keeps each ID once and at most eight", () => {
  const input = [
    { id: "a", name: "A" },
    { id: "a", name: "again" },
    { id: "bad id" },
    null,
    ...Array.from({ length: 10 }, (_, index) => ({ id: `r${index}` })),
  ];
  const normalized = refs.normalizeRoleMentionReferences(input);
  assert.equal(refs.MAX_ROLE_MENTIONS, 8);
  assert.equal(normalized.length, 8);
  assert.deepEqual(normalized[0], { id: "a", name: "A" });
  assert.deepEqual(
    normalized.map((item) => item.id),
    ["a", "r0", "r1", "r2", "r3", "r4", "r5", "r6"],
  );
  assert.deepEqual(refs.normalizeRoleMentionReferences("nope"), []);
});

test("plain text shows a role as @name", () => {
  assert.equal(
    buildUserMessageDisplayText("ask [role: Reviewer](role:rev) to look"),
    "ask @Reviewer to look",
  );
});

test("a draft built from text names no role unless the request lists it", () => {
  const text = "hi [role: Reviewer](role:rev)";
  const fromText = createTextComposerDraft(text);
  assert.deepEqual(fromText.roleMentions, []);
  assert.equal(fromText.text, text);
  const listed = createTextComposerDraft(text, [], [{ id: "rev" }, { id: "rev" }, { id: "no way" }]);
  assert.deepEqual(listed.roleMentions, [{ id: "rev", name: "rev" }]);
  // Sending the text as is keeps the token for the model to read.
  assert.equal(buildTextFromComposerDraft(listed), text);
  const picked = {
    ...fromText,
    segments: [
      { type: "text", text: "ask " },
      { type: "roleMention", role: { id: "rev", name: "Reviewer" } },
    ],
  };
  assert.equal(buildTextFromComposerDraft(picked), "ask [role: Reviewer](role:rev)");
});

test("a send carries only enabled roles of a backend with agent_roles", () => {
  const roles = [
    { id: "rev", name: "Reviewer​", description: "", prompt: "", enabled: true },
    { id: "off", name: "Off", description: "", prompt: "", enabled: false },
  ];
  const picks = [
    { id: "rev", name: "old name" },
    { id: "off", name: "Off" },
    { id: "gone", name: "Gone" },
  ];
  store.publishComposerRoles({ supported: true, roles, canChoose: () => false, mentionable: true });
  assert.deepEqual(usableRoleMentions(picks), [{ id: "rev", name: "Reviewer" }]);
  store.publishComposerRoles({ supported: true, roles, canChoose: () => false, mentionable: false });
  assert.deepEqual(usableRoleMentions(picks), []);
  store.publishComposerRoles({ supported: false, roles: [], canChoose: () => false });
  assert.deepEqual(usableRoleMentions(picks), []);
});
