// Review regression: the composer's conversation chip reserves room for its
// own horizontal margins only (max-w-[calc(100% - 0.25rem)] = mx-0.5 twice),
// but the editor gives every .mention-chip a larger end margin
// ([&_.mention-chip]:me-1.5). A long title then makes the chip plus its
// margins wider than the editor line: measured in Chromium with the compiled
// Tailwind CSS of both hosts, the editor's scrollWidth exceeds clientWidth by
// 4px at 1280 and 390 (GUI 711/715, 333/337; WebUI the same), so the
// overflow-x-hidden editor becomes horizontally scrollable by 4px.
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

const { MentionComposer } = env.loadModule("@liveagent/ui/components/chat/MentionComposer.tsx");
const { createConversationMentionChip } = env.loadModule(
  "@liveagent/ui/components/chat/MentionComposerInternals.tsx",
);

// Tailwind v4 default spacing: one step is 0.25rem.
const SPACING_REM = 0.25;

function classTokens(className) {
  return className.split(/\s+/).filter(Boolean);
}

/** rem of `prefix-N` (e.g. mx-0.5 -> 0.125), or null when absent. */
function spacingRem(tokens, prefix) {
  for (const token of tokens) {
    const match = new RegExp(`^${prefix.replace(/[[\]&.]/g, "\\$&")}-(\\d+(?:\\.\\d+)?)$`).exec(
      token,
    );
    if (match) return Number(match[1]) * SPACING_REM;
  }
  return null;
}

function maxWidthReserveRem(tokens) {
  for (const token of tokens) {
    const match = /^max-w-\[calc\(100%(?:_-_|-)(\d+(?:\.\d+)?)rem\)\]$/.exec(token);
    if (match) return Number(match[1]);
  }
  return null;
}

test("a long conversation chip and its editor margins fit inside the composer line", async () => {
  const host = document.createElement("div");
  document.body.append(host);
  const root = env.createRoot(host);
  await env.act(async () =>
    root.render(
      env.React.createElement(MentionComposer, {
        workdir: "",
        enabledSkills: [],
        conversations: [],
        mentionApps: [],
        onSend: () => {},
      }),
    ),
  );
  const editor = host.querySelector('[role="textbox"]');
  assert.ok(editor);
  const chip = createConversationMentionChip({ id: "conv-long", title: "很长的会话标题".repeat(40) });
  assert.ok(chip);

  const chipTokens = classTokens(chip.className);
  const editorTokens = classTokens(editor.className);
  const reserve = maxWidthReserveRem(chipTokens);
  assert.notEqual(reserve, null, `chip has a max-width reserve: ${chip.className}`);
  const chipMarginX = spacingRem(chipTokens, "mx") ?? 0;
  const marginStart = spacingRem(editorTokens, "[&_.mention-chip]:ms") ?? chipMarginX;
  const marginEnd = spacingRem(editorTokens, "[&_.mention-chip]:me") ?? chipMarginX;

  assert.ok(
    marginStart + marginEnd <= reserve,
    `chip margins inside the editor (${marginStart}rem + ${marginEnd}rem) exceed the ${reserve}rem the chip's max-width leaves`,
  );
  await env.act(async () => root.unmount());
});
