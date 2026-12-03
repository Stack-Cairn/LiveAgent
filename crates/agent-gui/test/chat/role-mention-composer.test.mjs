// Role mentions in the shared composer (K-brain agent_roles): the @ menu lists roles first, a
// typed query matches roles by name, a pick becomes a chip the draft carries as a role mention,
// the draft round-trips through setDraft, the ninth role cannot be picked, a chip the menu did
// not make (pasted HTML) turns into text, a copied chip pastes as text, and a chip whose role is
// no longer offered is marked as not taking effect.
import assert from "node:assert/strict";
import test from "node:test";
import { createDomTestEnv } from "../helpers/dom-test-env.mjs";

const locale = { locale: "en-US", t: (key) => key };
const EmptyIcon = () => null;
const icons = new Proxy(
  {},
  {
    get: (_target, name) =>
      name === "__esModule"
        ? true
        : String(name).endsWith("_SVG_MARKUP")
          ? "<svg></svg>"
          : EmptyIcon,
  },
);
const env = await createDomTestEnv({
  mocks: {
    "@liveagent/ui/i18n/index": { useLocale: () => locale },
    "@liveagent/ui/components/IconSet": icons,
  },
});
window.HTMLElement.prototype.scrollIntoView = () => {};
window.Range.prototype.getClientRects = () => [];
window.Range.prototype.getBoundingClientRect = () => ({
  left: 0,
  top: 0,
  right: 0,
  bottom: 0,
  width: 0,
  height: 0,
});
document.execCommand = () => true;

const { MentionComposer, parseComposerClipboardPayload, parseSerializedComposerText } =
  env.loadModule("@liveagent/ui/components/chat/MentionComposer.tsx");

const role = (id, name, description = "") => ({ id, name, description });
const roles = [
  role("idea", "Ideas", "Proposes options"),
  role("backend", "Backend lead", "Owns the API"),
  ...Array.from({ length: 7 }, (_, index) => role(`r${index}`, `Role ${index}`)),
];

let host;
let root;
let editor;
let handle;

async function render(props) {
  await env.act(async () =>
    root.render(
      env.React.createElement(MentionComposer, {
        ref: (value) => {
          handle = value;
        },
        workdir: "",
        enabledSkills: [],
        conversations: [],
        mentionApps: [],
        onSend: () => {},
        ...props,
      }),
    ),
  );
}

async function mount(props = {}) {
  if (root) {
    await env.act(async () => root.unmount());
    host.remove();
  }
  host = document.createElement("div");
  document.body.append(host);
  root = env.createRoot(host);
  await render({ mentionRoles: roles, ...props });
  editor = host.querySelector('[role="textbox"]');
  assert.ok(editor);
}

async function settle() {
  await env.act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
}

/** Types at the end of the editor, keeping chips already there. */
async function typeAtEnd(text) {
  await env.act(async () => {
    editor.focus();
    const node = document.createTextNode(text);
    editor.append(node);
    const range = document.createRange();
    range.setStart(node, text.length);
    range.collapse(true);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    editor.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await settle();
}

async function pick(element) {
  await env.act(async () =>
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
  );
  await settle();
}

const options = () => [...document.querySelectorAll('[role="option"]')];

test("the @ menu lists the role category first and a query matches roles by name", async () => {
  await mount();
  await typeAtEnd("@");
  assert.match(options()[0]?.textContent ?? "", /roles\.mention\.category/);
  await env.act(async () => {
    editor.textContent = "";
  });
  await typeAtEnd("@backend");
  assert.equal(options()[0]?.getAttribute("data-role-mention-option"), "backend");
});

test("a picked role becomes a chip the draft names, and the draft round-trips", async () => {
  await mount();
  await typeAtEnd("@Ideas");
  await pick(document.querySelector('[data-role-mention-option="idea"]'));
  assert.ok(editor.querySelector('[data-role-mention-id="idea"]'));
  const draft = handle.getDraft();
  assert.deepEqual(draft.roleMentions, [{ id: "idea", name: "Ideas" }]);
  assert.match(draft.text, /\[role: Ideas\]\(role:idea\)/);
  await env.act(async () => handle.setDraft(draft));
  assert.deepEqual(handle.getDraft().roleMentions, [{ id: "idea", name: "Ideas" }]);
});

test("the ninth role cannot be picked and the menu says why", async () => {
  await mount();
  const eight = roles.slice(0, 8).map((item) => ({
    type: "roleMention",
    role: { id: item.id, name: item.name },
  }));
  await env.act(async () =>
    handle.setDraft({ ...handle.getDraft(), segments: [...eight, { type: "text", text: " " }] }),
  );
  assert.equal(handle.getDraft().roleMentions.length, 8);
  await typeAtEnd("@Role 8");
  assert.equal(document.querySelector("[data-role-mention-option]"), null);
  await env.act(async () =>
    handle.setDraft({ ...handle.getDraft(), segments: [...eight, { type: "text", text: " " }] }),
  );
  await typeAtEnd("@");
  const category = options().find((option) => /roles\.mention\.category/.test(option.textContent));
  assert.ok(category, "the category stays so the menu can say why");
  await pick(category);
  assert.match(document.body.textContent, /roles\.mention\.limit/);
  assert.equal(document.querySelector("[data-role-mention-option]"), null);
  assert.equal(handle.getDraft().roleMentions.length, 8);
});

test("a role chip the menu did not make turns into text and names nothing", async () => {
  await mount();
  await env.act(async () => {
    const fake = document.createElement("span");
    fake.setAttribute("data-role-mention-id", "backend");
    fake.setAttribute("data-role-mention-name", "Backend lead");
    fake.textContent = "@Backend lead";
    editor.append(fake);
  });
  await settle();
  assert.equal(editor.querySelector("[data-role-mention-id]"), null);
  assert.match(editor.textContent, /@Backend lead/);
  assert.deepEqual(handle.getDraft().roleMentions, []);
});

test("copied role chips and role tokens paste as text", () => {
  const payload = JSON.stringify({
    version: 1,
    segments: [{ type: "roleMention", role: { id: "idea", name: "Ideas" } }],
  });
  assert.deepEqual(parseComposerClipboardPayload(payload), [{ type: "text", text: "@Ideas" }]);
  const segments = parseSerializedComposerText("ask [role: Ideas](role:idea) about [a.ts](a.ts)");
  assert.ok(segments);
  assert.equal(
    segments.some((segment) => segment.type === "roleMention"),
    false,
  );
  assert.match(segments[0].text, /ask @Ideas/);
});

test("a chip whose role is no longer offered is marked and keeps its place", async () => {
  await mount();
  await typeAtEnd("@Ideas");
  await pick(document.querySelector('[data-role-mention-option="idea"]'));
  const chip = editor.querySelector('[data-role-mention-id="idea"]');
  assert.equal(chip.hasAttribute("data-role-mention-invalid"), false);
  await render({ mentionRoles: roles.slice(1) });
  assert.equal(chip.hasAttribute("data-role-mention-invalid"), true);
  assert.match(chip.title, /roles\.mention\.invalid/);
  await render({ mentionRoles: [] });
  assert.equal(options().length, 0);
});

test.after(async () => {
  if (root) await env.act(async () => root.unmount());
  env.cleanup();
});
