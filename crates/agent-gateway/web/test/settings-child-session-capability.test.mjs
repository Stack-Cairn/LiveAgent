// The settings page shows the StartSession policy row only when
// settingsHost.kbrain.getCapabilities reports model_child_sessions. The WebUI's settings host
// must be able to read the capability, or WebUI users can never set the policy that runs on
// the desktop / K-brain behind the Gateway.
import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { createWebModuleLoader } from "../../test/helpers/load-web-module.mjs";

const loader = createWebModuleLoader({ rootDir: fileURLToPath(new URL("../", import.meta.url)) });
const { settingsHostAdapter } = loader.loadModule("src/agent-ui-adapters/settingsExtension.tsx");

test("the WebUI settings host can read K-brain capabilities (StartSession policy row)", () => {
  assert.equal(settingsHostAdapter.isKbrain, true);
  assert.equal(
    typeof settingsHostAdapter.kbrain.getCapabilities,
    "function",
    "without getCapabilities SettingsPage keeps childSessions false and hides the StartSession row",
  );
});

test("unknown capabilities read as configurable for synced rows; sandboxed UI stays off", async () => {
  const capabilities = await settingsHostAdapter.kbrain.getCapabilities();
  // StartSession policy and the child limit (SettingsPage childSessions).
  assert.equal(capabilities.model_child_sessions, 1);
  // Rows shown before the adapter had getCapabilities must stay shown.
  for (const name of ["memory_switch", "memory_organizer_settings", "permission_rules", "web_search_fallback"]) {
    assert.equal(capabilities[name], 1, name);
  }
  for (const name of ["plugins", "plugin_ui", "html_previews"]) {
    assert.equal(capabilities[name], undefined, name);
  }
});
