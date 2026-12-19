import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

const controlStylesSource = readFileSync(
  new URL("../../../agent-ui/src/lib/chat/composerControlStyles.ts", import.meta.url),
  "utf8",
);
const safetySelectorSource = readFileSync(
  new URL("../../../agent-ui/src/components/chat/CommandSafetyModeSelector.tsx", import.meta.url),
  "utf8",
);
const modelControlsSource = readFileSync(
  new URL("../../../agent-ui/src/components/chat/ComposerModelControls.tsx", import.meta.url),
  "utf8",
);
const composerSource = readFileSync(
  new URL("../../../agent-ui/src/pages/chat/ChatComposerBar.tsx", import.meta.url),
  "utf8",
);

test("mobile composer model and branch controls keep truncated labels visible", () => {
  assert.match(
    controlStylesSource,
    /web:max-480:w-auto[^"\n]*web:max-480:min-w-0[^"\n]*web:max-480:flex-1/,
  );
  assert.match(
    controlStylesSource,
    /web:max-480:block/,
  );
  assert.match(controlStylesSource, /min-w-0 truncate/);
  assert.match(
    controlStylesSource,
    /web:max-480:\[&_>svg:last-child\]:block/,
  );
});

test("sandbox control is icon-only and sits before the model picker", () => {
  assert.match(safetySelectorSource, /web:max-480:flex-none/);
  assert.match(safetySelectorSource, /w-8 justify-center gap-0 px-0/);
  assert.doesNotMatch(safetySelectorSource, /COMPOSER_CONTROL_LABEL_CLASS/);
  assert.doesNotMatch(safetySelectorSource, /ChevronDown/);
  assert.ok(
    composerSource.indexOf("<CommandSafetyModeSelector") <
      composerSource.indexOf("<ComposerModelControls"),
  );
  assert.match(
    safetySelectorSource,
    /web:max-480:w-8[^"\n]*web:max-480:px-0/,
  );
});

test("model picker does not autofocus search on touch", () => {
  assert.match(modelControlsSource, /initialFocus=\{resolveModelPickerInitialFocus\}/);
  assert.match(modelControlsSource, /openType === "touch"/);
  assert.match(modelControlsSource, /\(hover: none\) and \(pointer: coarse\)/);
  assert.match(modelControlsSource, /return popoverContentRef\.current \?\? false;/);
  // 模型页的搜索框只在非粗指针下获得焦点（触控下会弹软键盘）。
  assert.match(
    modelControlsSource,
    /view === "model" && !isCoarsePointer\(\) && searchInputRef\.current/,
  );
  assert.match(modelControlsSource, /searchInputRef\.current\.focus\(\);/);
});

test("the standalone app keeps the composer controls behind the plus button", () => {
  for (const file of ["GatewayAppView.tsx", "workbench/GatewayConversationPaneHost.tsx"]) {
    const host = readFileSync(new URL(`../src/app/${file}`, import.meta.url), "utf8");
    assert.match(host, /collapseControls=\{isStandaloneApp\(\)\}/, file);
  }
  // /model has to show the controls: the picker hangs on one of them.
  assert.match(composerSource, /!collapseControls \|\| controlsOpen \|\| modelPickerOpen/);
  assert.match(composerSource, /hidden=\{!showControls\}/);
});
