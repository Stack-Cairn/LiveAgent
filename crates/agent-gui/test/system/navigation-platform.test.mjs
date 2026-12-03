import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

test("Win32 with a Macintosh user agent still blocks Alt+Left history navigation", (t) => {
  t.mock.getter(globalThis, "navigator", () => ({
    userAgent: "Mozilla/5.0 (Macintosh)",
    platform: "Win32",
  }));
  const loader = createTsModuleLoader();
  const { inferRuntimePlatform } = loader.loadModule("src/lib/runtimePlatform.ts");
  const { shouldBlockBrowserKeyDefault } = loader.loadModule(
    "src/lib/system/webviewNavigationGuard.ts",
  );
  const event = {
    key: "ArrowLeft",
    code: "ArrowLeft",
    altKey: true,
    ctrlKey: false,
    metaKey: false,
  };
  const options = { isMac: inferRuntimePlatform() === "macos", allowReloadChords: false };
  assert.equal(shouldBlockBrowserKeyDefault(event, options), true);
});
