import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { readLock } from "./prepare-kbrain.mjs";

const root = fileURLToPath(new URL("../../", import.meta.url));
const gatewayDir = join(root, "crates/agent-gateway");
const defaultOutput = join(root, "crates/agent-mobile/android/app/src/main/jniLibs");

// Keep the API level equal to minSdk in crates/agent-mobile/android/app/build.gradle.kts.
const MIN_SDK = 26;
// x86_64 only helps on emulators, and only with seccomp off: the Gateway's
// SQLite makes calls there that Android does not allow apps (see mobile.md).
const ABIS = {
  "arm64-v8a": { goarch: "arm64", clang: `aarch64-linux-android${MIN_SDK}-clang` },
  x86_64: { goarch: "amd64", clang: `x86_64-linux-android${MIN_SDK}-clang` },
};

/** K-brain compiles for Android without these, but then cannot create its configuration and runs in UTC. */
export const ANDROID_SOURCES = ["internal/exclusive/publish_android.go", "cmd/kn/timezone_android.go"];

async function findNdk(env) {
  const explicit = env.ANDROID_NDK_HOME || env.ANDROID_NDK_ROOT;
  if (explicit) return explicit;
  const sdk = env.ANDROID_HOME || env.ANDROID_SDK_ROOT;
  const versions = sdk ? await readdir(join(sdk, "ndk")).catch(() => []) : [];
  const newest = versions.sort((a, b) => a.localeCompare(b, "en", { numeric: true })).at(-1);
  if (!newest) throw new Error("Android NDK not found; install one with sdkmanager or set ANDROID_NDK_HOME");
  return join(sdk, "ndk", newest);
}

const HOST_TAGS = { linux: "linux-x86_64", darwin: "darwin-x86_64", win32: "windows-x86_64" };

/**
 * Builds K-brain and the Gateway as Android executables for the APK. cgo is
 * required: Go's own DNS resolver does not work on Android. The Gateway embeds
 * the WebUI, so build that first.
 */
export async function buildAndroidBackend(options = {}) {
  const env = options.env ?? process.env;
  const run = options.run ?? execFileSync;
  const output = resolve(options.output ?? defaultOutput);
  const abis = options.abis?.length ? options.abis : ["arm64-v8a"];
  for (const abi of abis) if (!ABIS[abi]) throw new Error(`unsupported ABI: ${abi}`);
  if (!existsSync(options.webDist ?? join(gatewayDir, "web/dist/index.html"))) {
    throw new Error("the Gateway WebUI is not built; run: make webui");
  }
  const toolchain = join(await findNdk(env), "toolchains/llvm/prebuilt", HOST_TAGS[process.platform], "bin");
  const exe = process.platform === "win32" ? ".cmd" : "";

  const lock = await readLock(options.lock);
  const temporary = await mkdtemp(join(tmpdir(), "liveagent-android-"));
  try {
    // --source-dir builds that checkout as it is, for work on K-brain itself.
    let kbrain = options.sourceDir && resolve(options.sourceDir);
    let revision = "local";
    if (!kbrain) {
      kbrain = join(temporary, "source");
      // Set while the revision the desktop app bundles has no Android support yet.
      revision = lock.androidSourceRevision ?? lock.sourceRevision;
      run("git", ["clone", "--no-checkout", "--", lock.repository, kbrain], { stdio: "inherit" });
      run("git", ["-C", kbrain, "checkout", "--detach", revision], { stdio: "inherit" });
    }
    const missing = ANDROID_SOURCES.filter((file) => !existsSync(join(kbrain, file)));
    if (missing.length > 0) {
      throw new Error(`this K-brain revision (${revision}) has no Android support: ${missing.join(", ")} missing`);
    }
    // Leave no program of an ABI that was not asked for: the APK packs them all.
    await rm(output, { recursive: true, force: true });
    for (const abi of abis) {
      const { goarch, clang } = ABIS[abi];
      const directory = join(output, abi);
      await mkdir(directory, { recursive: true });
      const buildEnv = { ...env, CGO_ENABLED: "1", GOOS: "android", GOARCH: goarch, CC: join(toolchain, `${clang}${exe}`) };
      const build = (cwd, name, flags, command) =>
        run("go", ["build", "-trimpath", "-ldflags", `-s -w${flags}`, "-o", join(directory, name), command], {
          cwd,
          env: buildEnv,
          stdio: "inherit",
        });
      // The lib*.so names make the installer unpack them to the only place apps may execute from.
      build(kbrain, "libkbrain.so", ` -X main.version=dev -X main.revision=${revision}`, "./cmd/kn");
      build(gatewayDir, "libgateway.so", "", "./cmd/gateway");
    }
    return { output, abis, revision };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { values } = parseArgs({
      options: {
        abi: { type: "string", multiple: true },
        lock: { type: "string" },
        "source-dir": { type: "string" },
        "output-dir": { type: "string" },
      },
    });
    const built = await buildAndroidBackend({
      abis: values.abi,
      lock: values.lock,
      sourceDir: values["source-dir"],
      output: values["output-dir"],
    });
    console.log(`Built K-brain (${built.revision}) and the Gateway for ${built.abis.join(", ")} in ${built.output}`);
  } catch (error) {
    console.error(`Android backend build failed: ${error.message}`);
    process.exitCode = 1;
  }
}
