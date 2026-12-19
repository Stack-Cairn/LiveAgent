import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { ANDROID_SOURCES, buildAndroidBackend } from "./build-android-backend.mjs";
import { readLock } from "./prepare-kbrain.mjs";

async function fixture(run) {
  const root = await mkdtemp(join(tmpdir(), "android-backend-test-"));
  try {
    const put = async (path) => {
      await mkdir(dirname(join(root, path)), { recursive: true });
      await writeFile(join(root, path), "");
      return join(root, path);
    };
    await put("sdk/ndk/9.0.1/x");
    await put("sdk/ndk/29.0.2/x");
    for (const source of ANDROID_SOURCES) await put(join("kbrain", source));
    const calls = [];
    await run({
      root,
      calls,
      options: {
        env: { ANDROID_HOME: join(root, "sdk") },
        webDist: await put("index.html"),
        output: join(root, "out"),
        sourceDir: join(root, "kbrain"),
        run: (command, args, options) => calls.push({ command, args, options }),
      },
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

test("builds both programs with the newest NDK and cgo", () =>
  fixture(async ({ root, calls, options }) => {
    await buildAndroidBackend({ ...options, abis: ["arm64-v8a", "x86_64"] });
    assert.deepEqual(
      calls.map(({ args }) => [args[args.indexOf("-o") + 1].slice(root.length), args.at(-1)]),
      [
        ["/out/arm64-v8a/libkbrain.so", "./cmd/kn"],
        ["/out/arm64-v8a/libgateway.so", "./cmd/gateway"],
        ["/out/x86_64/libkbrain.so", "./cmd/kn"],
        ["/out/x86_64/libgateway.so", "./cmd/gateway"],
      ],
    );
    const { env } = calls[0].options;
    assert.deepEqual([env.CGO_ENABLED, env.GOOS, env.GOARCH], ["1", "android", "arm64"]);
    assert.match(env.CC, /ndk.29\.0\.2.*aarch64-linux-android26-clang/);
  }));

test("targets the minSdk of the app", async () => {
  const gradle = await readFile(new URL("../../crates/agent-mobile/android/app/build.gradle.kts", import.meta.url), "utf8");
  const script = await readFile(new URL("./build-android-backend.mjs", import.meta.url), "utf8");
  assert.equal(/minSdk = (\d+)/.exec(gradle)[1], /MIN_SDK = (\d+)/.exec(script)[1]);
});

test("without a source directory the locked revision is built", () =>
  fixture(async ({ calls, options }) => {
    const lock = await readLock();
    const attempt = buildAndroidBackend({ ...options, sourceDir: undefined });
    await assert.rejects(attempt, /no Android support/); // The fake clone is empty.
    assert.deepEqual([calls[0].args.at(-2), calls[1].args.at(-1)], [
      lock.repository,
      lock.androidSourceRevision ?? lock.sourceRevision,
    ]);
  }));

test("a K-brain without Android support is refused and earlier programs stay", () =>
  fixture(async ({ root, calls, options }) => {
    await mkdir(join(root, "out/arm64-v8a"), { recursive: true });
    await rm(join(root, "kbrain", ANDROID_SOURCES[0]));
    await assert.rejects(buildAndroidBackend(options), /publish_android\.go missing/);
    assert.equal(calls.length, 0);
    assert.ok(existsSync(join(root, "out/arm64-v8a")));
  }));

test("missing prerequisites are named", () =>
  fixture(async ({ options }) => {
    await assert.rejects(buildAndroidBackend({ ...options, env: {} }), /NDK not found/);
    await assert.rejects(buildAndroidBackend({ ...options, webDist: "/nonexistent" }), /make webui/);
    await assert.rejects(buildAndroidBackend({ ...options, abis: ["mips"] }), /unsupported ABI: mips/);
  }));
