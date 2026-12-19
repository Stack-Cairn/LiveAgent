// End-to-end check of the Android app on a device or emulator:
//   node crates/agent-mobile/test/android-smoke.mjs <debug.apk> <output-dir>
// Installs the APK, then drives its WebView over the DevTools protocol: the app
// signs in by itself, chats with a mock model on this machine, runs a command
// on the device, reaches the internet, recovers from a killed K-brain and works
// again after the app was closed.
// `--timeout <seconds>` per step; an emulator without KVM needs far more than 120.
// `--cdp <http-url>` checks an already running WebUI in a desktop browser instead.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { parseArgs } from "node:util";

const APP = "com.xiaofei.liveagent.mobile";
const MODEL_PORT = 48180;
const { values, positionals } = parseArgs({
  options: { cdp: { type: "string" }, timeout: { type: "string", default: "120" } },
  allowPositionals: true,
});
const TIMEOUT = Number(values.timeout) * 1000;
const [apk, output = "android-smoke"] = values.cdp ? [undefined, positionals[0]] : positionals;
if (!values.cdp && !apk) throw new Error("usage: android-smoke.mjs <debug.apk> [output-dir]");
mkdirSync(output, { recursive: true });

const adb = (...args) => execFileSync("adb", args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const shell = (command) => adb("shell", command).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitFor(what, check, timeout = TIMEOUT) {
  const deadline = Date.now() + timeout;
  let last;
  while (Date.now() < deadline) {
    try {
      const value = await check();
      if (value) {
        console.log(`ok - ${what}`);
        return value;
      }
    } catch (error) {
      last = error;
    }
    await sleep(500);
  }
  throw new Error(`timed out: ${what}${last ? ` (${last.message})` : ""}`);
}

/** Answers "pong"; a message `run: <command>` makes it call the shell tool and repeat the result. */
function startModel() {
  const server = createServer(async (request, response) => {
    let text = "";
    for await (const chunk of request) text += chunk;
    const { messages = [], tools = [] } = JSON.parse(text || "{}");
    const last = messages.at(-1) ?? {};
    const content =
      typeof last.content === "string" ? last.content : (last.content ?? []).map((part) => part.text ?? "").join("");
    const command = last.role === "user" && /run: (.+)/.exec(content)?.[1];
    const tool = tools.map((item) => item.function?.name).find((name) => /^bash$/i.test(name ?? ""));
    response.writeHead(200, { "content-type": "text/event-stream" });
    const send = (delta, finish_reason = null) =>
      response.write(
        `data: ${JSON.stringify({ id: "x", object: "chat.completion.chunk", created: 1, model: "mock-1", choices: [{ index: 0, delta, finish_reason }] })}\n\n`,
      );
    if (command && tool) {
      const call = { name: tool, arguments: JSON.stringify({ command }) };
      send({ role: "assistant", tool_calls: [{ index: 0, id: "call_1", type: "function", function: call }] });
      send({}, "tool_calls");
    } else {
      send({ role: "assistant", content: last.role === "tool" ? `result: ${content}` : "pong" });
      send({}, "stop");
    }
    response.end("data: [DONE]\n\n");
  });
  return new Promise((resolve) => server.listen(MODEL_PORT, "127.0.0.1", () => resolve(server)));
}

/** A minimal DevTools client for one page. */
async function connect(endpoint) {
  const pages = await (await fetch(`${endpoint}/json`)).json();
  const page = pages.find((item) => item.type === "page" && item.url.startsWith("http://127.0.0.1:"));
  if (!page) throw new Error("no WebUI page");
  const socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = () => reject(new Error("DevTools refused the connection"));
  });
  const pending = new Map();
  let id = 0;
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  };
  const send = (method, params = {}) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, ({ result, error }) => (error ? reject(new Error(error.message)) : resolve(result)));
      socket.send(JSON.stringify({ id, method, params }));
    });
  const evaluate = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", {
      expression,
      awaitPromise: true,
      returnByValue: true,
      userGesture: true,
    });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text);
    return result.value;
  };
  return { send, evaluate, close: () => socket.close(), text: () => evaluate("document.body.innerText") };
}

const CONFIG = {
  defaultProvider: "mock",
  defaultModel: "mock-1",
  providers: {
    mock: {
      name: "Mock",
      type: "codex",
      api: "openai-completions",
      baseUrl: `http://127.0.0.1:${MODEL_PORT}/v1`,
      apiKey: "unused",
      activeModels: ["mock-1"],
      models: [{ id: "mock-1", name: "mock-1", contextWindow: 128000, maxTokens: 4096 }],
    },
  },
};

async function chat(page, message) {
  await waitFor("the composer takes input", () =>
    page.evaluate(`(() => {
      const editor = [...document.querySelectorAll("[contenteditable=true], textarea")].at(-1);
      editor?.focus();
      return document.activeElement === editor && Boolean(editor);
    })()`),
  );
  await page.send("Input.insertText", { text: message });
  await waitFor(`sent "${message}"`, () =>
    page.evaluate(`(() => {
      const button = [...document.querySelectorAll("button")]
        .find((item) => /^(Send message|发送消息)/i.test(item.title || item.ariaLabel || "") && !item.disabled);
      button?.click();
      return Boolean(button);
    })()`),
  );
}

async function exercise(page) {
  // Signed in without asking for a token or an address.
  await waitFor("the WebUI is online", async () => /Online|在线/.test(await page.text()));

  await chat(page, "ping");
  await waitFor("the model answers", async () => (await page.text()).includes("pong"));

  const command = values.cdp ? "echo smoke-$((40+2))" : "echo smoke-$((40+2)) $(getprop ro.build.version.sdk) > a; cat a";
  const expected = values.cdp ? "smoke-42" : `smoke-42 ${shell("getprop ro.build.version.sdk")}`;
  await runCommand(page, "a command runs after approval", command, expected);

  // The Gateway downloads the catalog itself: name resolution and TLS work on the device.
  await waitFor("the internet is reachable", () =>
    page.evaluate(`fetch("/api/public/model-catalog").then((response) => response.ok)`),
  );
}

/** Starts the app and connects to the page it opens. */
async function launch() {
  shell(`am start -W -n ${APP}/.MainActivity`);
  await waitFor("K-brain and the Gateway run", () => programs().length === 2);
  const pid = shell(`pidof ${APP}`);
  const port = adb("forward", "tcp:0", `localabstract:webview_devtools_remote_${pid}`).trim();
  return waitFor("the page opens", () => connect(`http://127.0.0.1:${port}`));
}

const programs = () => shell("ps -A -o PID,NAME").match(/\d+(?= lib(kbrain|gateway)\.so)/g) ?? [];

async function runCommand(page, name, command, expected) {
  await chat(page, `run: ${command}`);
  await waitFor(name, async () => {
    await page.evaluate(`[...document.querySelectorAll("button")]
      .find((item) => /^(Allow once|允许本次)/.test(item.innerText))?.click()`);
    return (await page.text()).includes(`result: ${expected}`);
  });
}

async function testDevice() {
  adb("install", "-r", "-g", apk);
  adb("reverse", `tcp:${MODEL_PORT}`, `tcp:${MODEL_PORT}`);
  shell(`pm clear ${APP}`);
  shell(`pm grant ${APP} android.permission.POST_NOTIFICATIONS`);
  const data = "files/liveagent/k-brain";
  const config = Buffer.from(JSON.stringify(CONFIG)).toString("base64");
  shell(`run-as ${APP} sh -c 'mkdir -p ${data} && echo ${config} | base64 -d > ${data}/config.json'`);

  const page = await launch();
  await exercise(page);
  writeFileSync(join(output, "chat.png"), execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 }));

  const before = programs();
  const kbrain = shell("pidof libkbrain.so");
  shell(`run-as ${APP} kill -9 ${kbrain}`);
  await waitFor("both programs are replaced after a crash", () => {
    const now = programs();
    return now.length === 2 && now.every((item) => !before.includes(item));
  });
  await runCommand(page, "the open page works again", "echo again-$((1+1))", "again-2");
  page.close();

  shell(`am force-stop ${APP}`);
  await waitFor("nothing is left running after the app is gone", () => programs().length === 0, 30_000);

  const reopened = await launch();
  await runCommand(reopened, "the app works after a restart", "echo reopened-$((2+1))", "reopened-3");
  reopened.close();
}

const model = await startModel();
try {
  if (values.cdp) {
    const page = await connect(values.cdp);
    await exercise(page);
    page.close();
  } else {
    await testDevice();
  }
  console.log("Android smoke test passed");
} catch (error) {
  console.error(`not ok - ${error.message}`);
  process.exitCode = 1;
} finally {
  if (!values.cdp) {
    writeFileSync(join(output, "logcat.txt"), adb("logcat", "-d"));
    writeFileSync(
      join(output, "last-screen.png"),
      execFileSync("adb", ["exec-out", "screencap", "-p"], { maxBuffer: 1 << 26 }),
    );
  }
  model.close();
  model.closeAllConnections();
}
