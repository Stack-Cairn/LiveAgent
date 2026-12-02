// Edit and resend (createTextComposerDraft) keeps no role mention, so the resent message names
// no role (referenced_roles is empty) while its text still holds the role token
// "[role: Reviewer](role:reviewer)". The transcript must not show it as a role chip, as if the
// role had been named; the same holds for a token pasted as plain text or typed by hand.
import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const { createTextComposerDraft } = loader.loadModule("@liveagent/ui/lib/chat/composerDraft.ts");
const { tokenizeUserMessage } = loader.loadModule("@liveagent/ui/lib/chat/userMessageText.ts");

test("a resent message that names no role is not shown with a named-role chip", () => {
  const sent = "please ask [role: Reviewer](role:reviewer) to check it";
  const resend = createTextComposerDraft(sent);
  assert.deepEqual(resend.roleMentions, [], "edit and resend names no role");

  const shown = tokenizeUserMessage(resend.text, []);
  assert.equal(
    shown.some((segment) => segment.type === "role"),
    false,
    "the transcript shows a role chip only for a role the message named",
  );
});
