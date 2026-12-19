// Runs the script both apps inject into the WebUI, in a jsdom page.
// `node --test` from a checkout with the WebUI dependencies installed.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";

const require = createRequire(new URL("../../agent-gateway/web/package.json", import.meta.url));
const { JSDOM } = require("jsdom");
const source = readFileSync(new URL("../shared/bridge.js", import.meta.url), "utf8");

function openPage({ android = true, pixel = [17, 19, 23, 255] } = {}) {
  const messages = [];
  const { window } = new JSDOM('<!doctype html><body><div id="root"></div></body>', {
    runScripts: "outside-only",
    url: "https://gw.example.com/",
  });
  const port = { postMessage: (text) => messages.push(JSON.parse(text)) };
  if (android) window.LiveAgentMobile = port;
  else window.webkit = { messageHandlers: { liveagentMobile: port } };
  // jsdom has neither object URLs nor a canvas.
  let next = 0;
  window.URL.createObjectURL = () => `blob:https://gw.example.com/${next++}`;
  window.URL.revokeObjectURL = () => {};
  const page = { window, messages, pixel };
  window.HTMLCanvasElement.prototype.getContext = () => ({
    fillRect() {},
    getImageData: () => ({ data: page.pixel }),
  });
  window.eval(source);
  return page;
}

async function waitFor(check) {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const value = check();
    if (value) return value;
    await delay(10);
  }
  throw new Error("timed out");
}

/** What the WebUI does to save a file, including the immediate revoke. */
function download(window, blob, name) {
  const url = window.URL.createObjectURL(blob);
  const anchor = window.document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  window.document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  window.URL.revokeObjectURL(url);
}

for (const android of [true, false]) {
  test(`blob downloads survive an immediate revoke (${android ? "Android" : "iOS"})`, async () => {
    const { window, messages } = openPage({ android });
    download(window, new window.Blob(["héllo"], { type: "text/plain" }), "说明.txt");
    const message = await waitFor(() => messages.find((item) => item.type === "download"));
    assert.equal(message.name, "说明.txt");
    assert.match(message.mime, /^text\/plain/);
    assert.equal(Buffer.from(message.data, "base64").toString("utf8"), "héllo");
  });
}

test("an oversized download is reported instead of encoded", async () => {
  const { window, messages } = openPage();
  const blob = new window.Blob(["x"]);
  Object.defineProperty(blob, "size", { value: 65 * 1024 * 1024 });
  download(window, blob, "big.bin");
  const message = await waitFor(() => messages.find((item) => item.type.startsWith("download")));
  assert.deepEqual(message, { type: "download-failed", reason: "too-large" });
});

test("ordinary links are left to the page", () => {
  const { window, messages } = openPage();
  const anchor = window.document.createElement("a");
  anchor.href = "https://example.com/file.zip";
  anchor.download = "file.zip";
  window.document.body.appendChild(anchor);
  const event = new window.MouseEvent("click", { bubbles: true, cancelable: true });
  // Checked after every page listener ran; also keeps jsdom from navigating.
  let prevented;
  window.document.body.addEventListener("click", (e) => {
    prevented = e.defaultPrevented;
    e.preventDefault();
  });
  anchor.dispatchEvent(event);
  assert.equal(prevented, false);
  assert.equal(messages.filter((item) => item.type.startsWith("download")).length, 0);
});

test("the theme colour is reported once per change", async () => {
  const page = openPage();
  const themes = () => page.messages.filter((item) => item.type === "theme");
  await waitFor(() => themes().length === 1);
  assert.deepEqual(themes()[0], { type: "theme", color: "#111317", dark: true });

  page.window.document.documentElement.classList.add("same-colour");
  await delay(120);
  assert.equal(themes().length, 1);

  page.pixel = [255, 255, 255, 255];
  page.window.document.documentElement.classList.remove("same-colour");
  await waitFor(() => themes().length === 2);
  assert.deepEqual(themes()[1], { type: "theme", color: "#ffffff", dark: false });
});

test("injecting twice does not double the handlers", async () => {
  const { window, messages } = openPage();
  window.eval(source);
  download(window, new window.Blob(["x"]), "x.txt");
  await waitFor(() => messages.some((item) => item.type === "download"));
  await delay(50);
  assert.equal(messages.filter((item) => item.type === "download").length, 1);
});
