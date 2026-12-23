import assert from "node:assert/strict";
import test from "node:test";
import { createTsModuleLoader } from "../helpers/load-ts-module.mjs";

const loader = createTsModuleLoader();
const settings = loader.loadModule("src/lib/settings/index.ts");
const normalize = loader.loadModule("@liveagent/ui/lib/settings/normalize.ts");
const sync = loader.loadModule("@liveagent/ui/lib/settings/sync.ts");
const modelCatalog = loader.loadModule("@liveagent/ui/lib/models/modelCatalog.ts");
const RIGHT_DOCK_TAB_IDS = settings.RIGHT_DOCK_SINGLETON_TAB_IDS;

// 目录每日自动刷新会改动上游限额：断言"取到目录真值"的用例对照快照条目，
// 不写死数值。
function catalogLimits(section, modelId) {
  const entry = modelCatalog.MODEL_CATALOG[section].find((model) => model.id === modelId);
  assert.ok(entry, `${section}/${modelId} missing from the catalog snapshot`);
  return { contextWindow: entry.contextWindow, maxOutputToken: entry.maxOutputToken };
}

function pickLimits(limits) {
  return { contextWindow: limits.contextWindow, maxOutputToken: limits.maxOutputToken };
}

async function withNavigator(value, task) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, "navigator");
  Object.defineProperty(globalThis, "navigator", {
    configurable: true,
    enumerable: true,
    value,
  });
  try {
    return await task();
  } finally {
    if (previous) {
      Object.defineProperty(globalThis, "navigator", previous);
    } else {
      delete globalThis.navigator;
    }
  }
}

test("locale defaults to the system language when no saved preference exists", async () => {
  await withNavigator({ languages: ["en-GB", "zh-CN"], language: "en-GB" }, () => {
    assert.equal(settings.getDefaultSettings().locale, "en-US");
    assert.equal(settings.normalizeSettings({}).locale, "en-US");
    assert.equal(settings.normalizeSettings({ locale: "en-US" }).locale, "en-US");
    assert.equal(settings.normalizeSettings({ locale: "fr-FR" }).locale, "zh-CN");
    assert.equal(settings.normalizeSettings({ locale: null }).locale, "zh-CN");
  });
});

test("locale detection falls back to navigator.language", async () => {
  await withNavigator({ languages: [], language: "en-GB" }, () => {
    assert.equal(settings.getDefaultSettings().locale, "en-US");
  });
});

test("basic provider field normalizers trim values and remove duplicate models", () => {
  assert.equal(normalize.normalizeBaseUrl(" https://api.example.com/v1/// "), "https://api.example.com/v1//");
  assert.equal(normalize.normalizeBaseUrl(" https:/api.example.com/v1/ "), "https://api.example.com/v1");
  assert.equal(normalize.normalizeApiKey("  token  "), "token");
  assert.deepEqual(
    normalize.normalizeModels([" gpt-5 ", "", "gpt-5", "claude-sonnet"]),
    ["gpt-5", "claude-sonnet"],
  );
});

test("custom provider normalization defaults and filters ordered custom headers", () => {
  assert.deepEqual(settings.normalizeCustomProvider({}).customHeaders, []);

  const provider = settings.normalizeCustomProvider({
    customHeaders: [
      { key: " X-Request-ID ", value: " request-123 " },
      { key: "", value: "ignored" },
      { key: "   ", value: "ignored" },
      { key: "anthropic-beta", value: "feature-flag" },
      null,
    ],
  });

  assert.deepEqual(provider.customHeaders, [
    { key: "X-Request-ID", value: " request-123 " },
    { key: "anthropic-beta", value: "feature-flag" },
  ]);
});

test("codex provider normalization strips route suffixes and keeps only configured active models", () => {
  const provider = settings.normalizeCustomProvider({
    id: "codex-1",
    name: " Codex ",
    type: "codex",
    baseUrl: " https://api.openai.com/v1/responses/ ",
    apiKey: " key ",
    models: [" gpt-5.2-pro ", "gpt-5.2-pro", { id: "gpt-5.4-mini", contextWindow: "64000", maxTokens: "4096" }],
    activeModels: ["missing", "gpt-5.2-pro", "gpt-5.2-pro"],
    requestFormat: "not-valid",
    reasoning: "xhigh",
    promptCachingEnabled: true,
    nativeWebSearchEnabled: false,
  });

  assert.equal(provider.name, "Codex");
  assert.equal(provider.baseUrl, "https://api.openai.com/v1");
  assert.equal(provider.apiKey, "key");
  assert.equal(provider.requestFormat, "openai-responses");
  // Codex 默认自动选择端点支持的缓存提示协议。
  assert.equal(provider.promptCachingEnabled, true);
  assert.equal(provider.promptCacheHintMode, "auto");
  assert.equal(provider.nativeWebSearchEnabled, false);
  assert.deepEqual(provider.activeModels, ["gpt-5.2-pro"]);
  assert.deepEqual(
    provider.models.map((model) => model.id),
    ["gpt-5.2-pro", "gpt-5.4-mini"],
  );
  assert.equal(provider.models[0].contextWindow, 400_000);
  assert.equal(provider.models[0].maxOutputToken, 128_000);
  assert.equal(provider.models[1].contextWindow, 64_000);
  assert.equal(provider.models[1].maxOutputToken, 4_096);
});

test("full URL provider normalization preserves the final endpoint", () => {
  const provider = settings.normalizeCustomProvider({
    id: "codex-full-url",
    type: "codex",
    baseUrl: " https://relay.example.com/custom/v1/chat/completions?region=cn ",
    isFullUrl: true,
    modelsUrl: " https://models.example.com/catalog?api-version=2026-01 ",
  });

  assert.equal(provider.baseUrl, "https://relay.example.com/custom/v1/chat/completions?region=cn");
  assert.equal(provider.isFullUrl, true);
  assert.equal(provider.modelsUrl, "https://models.example.com/catalog?api-version=2026-01");
  assert.equal(provider.requestFormat, "openai-completions");
  assert.equal(settings.normalizeCustomProvider({ id: "legacy" }).isFullUrl, false);
  assert.equal(
    settings.normalizeCustomProvider({
      id: "gemini-models-url",
      type: "gemini",
      modelsUrl: "https://ignored.example.com/models",
    }).modelsUrl,
    undefined,
  );
});

test("claude provider normalization defaults routing, caching, and model limits", () => {
  const provider = settings.normalizeCustomProvider({
    id: "claude-1",
    type: "claude_code",
    baseUrl: " https://api.anthropic.com/v1/ ",
    models: [{ model: "claude-sonnet" }],
    activeModels: ["claude-sonnet"],
    promptCachingEnabled: undefined,
  });

  assert.equal(provider.baseUrl, "https://api.anthropic.com/v1");
  assert.equal(provider.requestFormat, undefined);
  assert.equal(provider.promptCachingEnabled, true);
  assert.equal(provider.nativeWebSearchEnabled, true);
  assert.equal(provider.models[0].contextWindow, 200_000);
  assert.equal(provider.models[0].maxOutputToken, 32_000);
});

test("codex provider normalization can disable prompt caching explicitly", () => {
  const provider = settings.normalizeCustomProvider({
    id: "codex-2",
    type: "codex",
    baseUrl: "https://relay.example/v1",
    promptCachingEnabled: false,
  });
  assert.equal(provider.promptCachingEnabled, false);
  assert.equal(provider.promptCacheHintMode, "none");
  assert.equal(provider.promptCacheRetention, undefined);
});

test("codex cache hint modes normalize provider and model overrides", () => {
  const explicit = settings.normalizeCustomProvider({
    id: "codex-explicit",
    type: "codex",
    promptCachingEnabled: false,
    promptCacheHintMode: "openrouter-session",
    models: [
      { id: "openai-model", promptCacheHintMode: "openai-key" },
      { id: "invalid-model", promptCacheHintMode: "invalid" },
    ],
  });
  assert.equal(explicit.promptCacheHintMode, "openrouter-session");
  assert.equal(explicit.promptCachingEnabled, true);
  assert.equal(explicit.models[0].promptCacheHintMode, "openai-key");
  assert.equal(explicit.models[1].promptCacheHintMode, undefined);

  const disabled = settings.normalizeCustomProvider({
    id: "codex-none",
    type: "codex",
    promptCacheHintMode: "none",
  });
  assert.equal(disabled.promptCacheHintMode, "none");
  assert.equal(disabled.promptCachingEnabled, false);

  const invalid = settings.normalizeCustomProvider({
    id: "codex-invalid",
    type: "codex",
    promptCacheHintMode: "invalid",
  });
  assert.equal(invalid.promptCacheHintMode, "auto");

  const nonCodex = settings.normalizeProviderModelConfig(
    { id: "claude-model", promptCacheHintMode: "openai-key" },
    "claude_code",
  );
  assert.equal(nonCodex.promptCacheHintMode, undefined);

  const builtinCodex = settings
    .getBuiltinCustomProviders()
    .find((provider) => provider.type === "codex");
  assert.equal(builtinCodex.promptCacheHintMode, "auto");
});

test("claude provider normalization keeps the long cache retention preference", () => {
  const provider = settings.normalizeCustomProvider({
    id: "claude-long",
    type: "claude_code",
    baseUrl: "https://api.anthropic.com/v1",
    promptCacheRetention: "long",
  });
  assert.equal(provider.promptCacheRetention, "long");

  const invalid = settings.normalizeCustomProvider({
    id: "claude-invalid",
    type: "claude_code",
    baseUrl: "https://api.anthropic.com/v1",
    promptCacheRetention: "forever",
  });
  assert.equal(invalid.promptCacheRetention, undefined);

  const codex = settings.normalizeCustomProvider({
    id: "codex-long",
    type: "codex",
    baseUrl: "https://api.openai.com/v1",
    promptCacheRetention: "long",
  });
  assert.equal(codex.promptCacheRetention, undefined, "retention is Anthropic-only");
});

test("model config normalization drops legacy persisted pricing", () => {
  // 计费功能已移除：旧设置里持久化的 cost 键在读侧归一时被丢弃。
  const provider = settings.normalizeCustomProvider({
    id: "relay-1",
    type: "codex",
    baseUrl: "https://relay.example/v1",
    models: [
      {
        id: "relay-model",
        contextWindow: 128_000,
        maxOutputToken: 8_192,
        cost: { input: 1.5, output: 6, cacheRead: 0.15, cacheWrite: 3 },
      },
      { id: "no-cost-model", contextWindow: 128_000, maxOutputToken: 8_192 },
    ],
  });

  assert.equal("cost" in provider.models[0], false);
  assert.equal("cost" in provider.models[1], false);
  assert.equal(provider.models[0].contextWindow, 128_000);
  assert.equal(provider.models[0].maxOutputToken, 8_192);
});

test("gemini provider normalization keeps native routing and model limits", () => {
  const provider = settings.normalizeCustomProvider({
    id: "gemini-1",
    name: " Gemini ",
    type: "gemini",
    baseUrl: " https://generativelanguage.googleapis.com/v1beta/ ",
    apiKey: " key ",
    models: [{ model: "gemini-3.5-flash" }],
    activeModels: ["gemini-3.5-flash"],
    requestFormat: "openai-responses",
    promptCachingEnabled: true,
    nativeWebSearchEnabled: false,
  });

  assert.equal(provider.name, "Gemini");
  assert.equal(provider.type, "gemini");
  assert.equal(provider.baseUrl, "https://generativelanguage.googleapis.com/v1beta");
  assert.equal(provider.apiKey, "key");
  assert.equal(provider.requestFormat, undefined);
  assert.equal(provider.promptCachingEnabled, false);
  assert.equal(provider.nativeWebSearchEnabled, false);
  assert.deepEqual(provider.activeModels, ["gemini-3.5-flash"]);
  assert.equal(provider.models[0].contextWindow, 1_048_576);
  assert.equal(provider.models[0].maxOutputToken, 65_536);
});

test("DeepSeek is the fifth built-in provider with Responses search enabled", () => {
  const providers = settings.getBuiltinCustomProviders();
  assert.deepEqual(
    providers.map((provider) => provider.type),
    ["claude_code", "codex", "gemini", "xai", "deepseek"],
  );

  const provider = providers.at(-1);
  assert.equal(provider.id, "builtin-deepseek");
  assert.equal(provider.name, "DeepSeek");
  assert.equal(provider.baseUrl, "https://api.deepseek.com");
  assert.equal(provider.reasoning, "high");
  assert.equal(provider.promptCachingEnabled, false);
  assert.equal(provider.promptCacheHintMode, undefined);
  assert.equal(provider.nativeWebSearchEnabled, true);
  assert.equal(provider.requestFormat, undefined);
});

test("DeepSeek provider normalization keeps native routing and native search", () => {
  const provider = settings.normalizeCustomProvider({
    id: "deepseek-1",
    name: " DeepSeek Relay ",
    type: "deepseek",
    baseUrl: " https://api.deepseek.com/v1/chat/completions/ ",
    requestFormat: "openai-responses",
    promptCachingEnabled: true,
    promptCacheHintMode: "openai-key",
    nativeWebSearchEnabled: true,
    models: ["deepseek-v4-flash", "deepseek-v4-pro"],
    activeModels: ["deepseek-v4-flash", "deepseek-v4-pro"],
  });

  assert.equal(provider.type, "deepseek");
  assert.equal(provider.baseUrl, "https://api.deepseek.com/v1/chat/completions");
  assert.equal(provider.requestFormat, undefined);
  assert.equal(provider.promptCachingEnabled, false);
  assert.equal(provider.promptCacheHintMode, undefined);
  assert.equal(provider.nativeWebSearchEnabled, true);
  assert.deepEqual(pickLimits(provider.models[0]), catalogLimits("deepseek", "deepseek-v4-flash"));
  assert.notDeepEqual(
    pickLimits(provider.models[0]),
    modelCatalog.PROVIDER_FALLBACK_LIMITS.deepseek,
  );
});

test("legacy Codex-group DeepSeek configs stay untouched — migration is user-driven", () => {
  // 存量 codex 分组挂 DeepSeek 的配置不做自动改判：用户自行迁移到正式
  // deepseek 分组（避免归一化层堆积一次性迁移逻辑）。
  const legacy = settings.normalizeCustomProvider({
    id: "legacy-deepseek",
    name: "DeepSeek",
    type: "codex",
    baseUrl: "https://api.deepseek.com/v1",
    apiKey: "sk-legacy",
    models: ["deepseek-chat"],
    activeModels: ["deepseek-chat"],
  });
  assert.equal(legacy.type, "codex");
  assert.equal(legacy.requestFormat, "openai-responses");
});

test("settings normalization drops stale selected models and preserves valid selections", () => {
  const customProviders = [
    {
      id: "provider-1",
      name: "Provider",
      type: "codex",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "key",
      models: ["gpt-5"],
      activeModels: ["gpt-5"],
    },
  ];

  const stale = settings.normalizeSettings({
    customProviders,
    selectedModel: { customProviderId: "provider-1", model: "missing" },
  });
  assert.equal(stale.selectedModel, undefined);

  const valid = settings.normalizeSettings({
    customProviders,
    selectedModel: { customProviderId: "provider-1", model: "gpt-5" },
  });
  assert.deepEqual(valid.selectedModel, { customProviderId: "provider-1", model: "gpt-5" });
});

test("custom settings migrate the legacy font family and normalize each typography role", () => {
  const defaults = settings.normalizeSettings({}).customSettings;
  assert.equal(defaults.interfaceFontFamily, "");
  assert.equal(defaults.chatFontFamily, "");
  assert.equal(defaults.codeFontFamily, "");

  const migrated = settings.normalizeSettings({ customSettings: { fontFamily: "Inter" } });
  assert.equal(migrated.customSettings.interfaceFontFamily, "Inter");
  assert.equal(Object.hasOwn(migrated.customSettings, "fontFamily"), false);

  const normalized = settings.normalizeSettings({
    customSettings: {
      interfaceFontFamily: 'Inter, "PingFang SC", sans-serif',
      chatFontFamily: "serif",
      codeFontFamily: "Menlo",
    },
  });
  assert.equal(normalized.customSettings.interfaceFontFamily, 'Inter, "PingFang SC", sans-serif');
  assert.equal(normalized.customSettings.chatFontFamily, "serif");
  assert.equal(normalized.customSettings.codeFontFamily, "Menlo");
  assert.equal(
    settings.normalizeSettings({
      customSettings: { codeFontFamily: "url(https://evil.example/font.woff2)" },
    }).customSettings.codeFontFamily,
    "",
  );
});

test("composer context display normalizes to the three-state union", () => {
  // 三档枚举（docs/design/composer-context-stats-bar.md §4.7）：默认统计状态栏。
  assert.equal(settings.getDefaultSettings().customSettings.composerContextDisplay, "statsBar");
  assert.equal(
    settings.normalizeSettings({ customSettings: {} }).customSettings.composerContextDisplay,
    "statsBar",
  );
  assert.equal(
    settings.normalizeSettings({ customSettings: { composerContextDisplay: "ring" } })
      .customSettings.composerContextDisplay,
    "ring",
  );
  assert.equal(
    settings.normalizeSettings({ customSettings: { composerContextDisplay: "both" } })
      .customSettings.composerContextDisplay,
    "both",
  );
  // 脏值/历史遗留值（如曾经设想过的 "auto"）一律落回默认，不留第四态。
  assert.equal(
    settings.normalizeSettings({ customSettings: { composerContextDisplay: "auto" } })
      .customSettings.composerContextDisplay,
    "statsBar",
  );
});

test("prompt clarify settings keep the follow-current fallback contract", () => {
  // 总开关缺省开启：老配置无此字段时澄清按钮保持可见（上线前行为）。
  assert.equal(settings.getDefaultSettings().customSettings.promptClarifyEnabled, true);
  assert.equal(
    settings.normalizeSettings({ customSettings: {} }).customSettings.promptClarifyEnabled,
    true,
  );
  assert.equal(
    settings.normalizeSettings({ customSettings: { promptClarifyEnabled: false } }).customSettings
      .promptClarifyEnabled,
    false,
  );

  const provider = {
    id: "provider-1",
    name: "P1",
    type: "claude_code",
    baseUrl: "https://api.example.com",
    apiKey: "key",
    models: ["model-1"],
    activeModels: ["model-1"],
  };
  // 有效选择保留；模型失效清空回「跟随当前对话模型」（commitMessageModel 同契约）。
  const kept = settings.normalizeSettings({
    customProviders: [provider],
    customSettings: { promptClarifyModel: { customProviderId: "provider-1", model: "model-1" } },
  });
  assert.deepEqual(kept.customSettings.promptClarifyModel, {
    customProviderId: "provider-1",
    model: "model-1",
  });
  assert.equal(
    settings.normalizeSettings({
      customProviders: [provider],
      customSettings: { promptClarifyModel: { customProviderId: "provider-1", model: "gone" } },
    }).customSettings.promptClarifyModel,
    undefined,
  );

  // 运行时解析器（两端共用）：未选/失效回退 null，由调用方落回当前对话模型。
  assert.deepEqual(settings.resolvePromptClarifyModel(kept), {
    provider: kept.customProviders.find((item) => item.id === "provider-1"),
    model: "model-1",
  });
  assert.equal(
    settings.resolvePromptClarifyModel({
      ...kept,
      customSettings: { ...kept.customSettings, promptClarifyModel: undefined },
    }),
    null,
  );
});

test("settings normalization canonicalizes project keyed maps with Windows path compatibility", () => {
  const normalized = settings.normalizeSettings({
    ssh: {
      hosts: [
        { id: "host-a", host: "example.com", username: "me" },
        { id: "host-b", host: "example.org", username: "me" },
      ],
      projectHostAssociations: {
        "c:/repo": ["host-b"],
        "C:\\Repo\\": ["host-a"],
      },
    },
    customSettings: {
      rightDock: {
        projects: {
          "C:\\Repo\\": {
            activeTabId: RIGHT_DOCK_TAB_IDS.fileTree,
            tabOrder: [
              RIGHT_DOCK_TAB_IDS.gitReview,
              "",
              RIGHT_DOCK_TAB_IDS.fileTree,
              RIGHT_DOCK_TAB_IDS.fileTree,
              "x".repeat(200),
            ],
            tabs: {
              [RIGHT_DOCK_TAB_IDS.fileTree]: {
                id: RIGHT_DOCK_TAB_IDS.fileTree,
                kind: "fileTree",
                projectPathKey: "C:\\Repo\\",
                createdAt: 1,
                uiState: {
                  query: "legacy",
                  selectedPath: "src\\main.ts",
                  expandedPaths: ["", "src", "src\\components", "src"],
                  showHidden: true,
                  revision: 2,
                },
              },
              [RIGHT_DOCK_TAB_IDS.gitReview]: {
                id: RIGHT_DOCK_TAB_IDS.gitReview,
                kind: "gitReview",
                projectPathKey: "C:\\Repo\\",
                createdAt: 2,
              },
              invalid: {
                id: "invalid",
                kind: "unknown",
                projectPathKey: "C:\\Repo\\",
                createdAt: 3,
              },
            },
          },
        },
      },
    },
  });

  assert.deepEqual(normalized.ssh.projectHostAssociations, {
    "c:/repo": ["host-b"],
  });
  assert.deepEqual(Object.keys(normalized.customSettings.rightDock.projects), ["c:/repo"]);
  assert.deepEqual(normalized.customSettings.rightDock.projects["c:/repo"], {
    activeTabId: RIGHT_DOCK_TAB_IDS.fileTree,
    tabOrder: [RIGHT_DOCK_TAB_IDS.gitReview, RIGHT_DOCK_TAB_IDS.fileTree],
    tools: {
      fileTree: {
        openedAt: 1,
        uiState: {
          query: "legacy",
          selectedPath: "src/main.ts",
          expandedPaths: ["", "src", "src/components"],
          showHidden: true,
          revision: 2,
        },
      },
      gitReview: {
        openedAt: 2,
      },
    },
    backgroundTasks: { opened: false, dismissedIds: [] },
    openVersion: 0,
    stateVersion: 0,
    writerId: "",
    lastUsedAt: 0,
  });
});

test("custom settings conversation title model only keeps enabled provider models", () => {
  const customProviders = [
    {
      id: "provider-1",
      name: "Provider",
      type: "codex",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "key",
      models: ["gpt-5", "gpt-5-mini"],
      activeModels: ["gpt-5-mini"],
    },
  ];

  const normalized = settings.normalizeSettings({
    customProviders,
    customSettings: {
      conversationTitleModel: { customProviderId: "provider-1", model: "gpt-5-mini" },
    },
  });
  assert.deepEqual(normalized.customSettings.conversationTitleModel, {
    customProviderId: "provider-1",
    model: "gpt-5-mini",
  });

  const stale = settings.normalizeSettings({
    customProviders,
    customSettings: {
      conversationTitleModel: { customProviderId: "provider-1", model: "gpt-5" },
    },
  });
  assert.equal(stale.customSettings.conversationTitleModel, undefined);

  const cleared = settings.updateCustomSettings(normalized, {
    conversationTitleModel: undefined,
  });
  assert.equal(cleared.customSettings.conversationTitleModel, undefined);
});

test("custom settings commit message model only keeps enabled provider models", () => {
  const customProviders = [
    {
      id: "provider-1",
      name: "Provider",
      type: "codex",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "key",
      models: ["gpt-5", "gpt-5-mini"],
      activeModels: ["gpt-5-mini"],
    },
  ];

  const normalized = settings.normalizeSettings({
    customProviders,
    customSettings: {
      commitMessageModel: { customProviderId: "provider-1", model: "gpt-5-mini" },
    },
  });
  assert.deepEqual(normalized.customSettings.commitMessageModel, {
    customProviderId: "provider-1",
    model: "gpt-5-mini",
  });

  // A model that is no longer active normalizes back to unset, which is the
  // "follow the current conversation model" fallback.
  const stale = settings.normalizeSettings({
    customProviders,
    customSettings: {
      commitMessageModel: { customProviderId: "provider-1", model: "gpt-5" },
    },
  });
  assert.equal(stale.customSettings.commitMessageModel, undefined);

  const cleared = settings.updateCustomSettings(normalized, {
    commitMessageModel: undefined,
  });
  assert.equal(cleared.customSettings.commitMessageModel, undefined);
});

test("chat runtime controls default and follow provider model reasoning support", () => {
  const defaults = settings.getDefaultSettings();
  assert.deepEqual(defaults.chatRuntimeControls, {
    thinkingEnabled: true,
    nativeWebSearchEnabled: true,
    planModeEnabled: false,
    reasoning: "high",
    reasoningByProvider: {
      claude_code: "high",
      codex_openai_responses: "high",
      codex_openai_completions: "high",
      gemini: "high",
      xai: "high",
      deepseek: "high",
    },
    reasoningByModel: {},
  });

  // 没有 modelId 就无法解析目录，拿不到任何档位。
  assert.deepEqual(settings.getChatRuntimeReasoningLevelsForProvider({}), []);

  // claude-opus-4-5：目录（models.dev）三档 low/medium/high，无 minimal/xhigh/max。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "claude_code",
      modelId: "claude-opus-4-5",
    }),
    ["low", "medium", "high"],
  );
  // claude-sonnet-5：目录声明 xhigh/max（adaptive 世代无 minimal）。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "claude_code",
      modelId: "claude-sonnet-5",
    }),
    ["low", "medium", "high", "xhigh", "max"],
  );
  // gpt-5.1：目录 none/low/medium/high → off + 三档。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "codex",
      requestFormat: "openai-responses",
      modelId: "gpt-5.1",
    }),
    ["low", "medium", "high"],
  );
  // gpt-5.2：目录额外声明 xhigh，仍无 max。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "codex",
      requestFormat: "openai-responses",
      modelId: "gpt-5.2",
    }),
    ["low", "medium", "high", "xhigh"],
  );
  // 目录外的聚合命名（qwen/qwen3-32b 带斜杠，生成期跳过）：标准四档兜底。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "codex",
      requestFormat: "openai-completions",
      modelId: "qwen/qwen3-32b",
    }),
    ["minimal", "low", "medium", "high"],
  );
  // gemini-2.5-flash：预算式（budget_tokens）→ 标准四档，无 xhigh/max。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "gemini",
      modelId: "gemini-2.5-flash",
    }),
    ["minimal", "low", "medium", "high"],
  );
  // gemini-3-pro-image：目录只有两档 low/high（gemini-3-pro-preview 已随
  // #425 上游目录刷新移除，改用同为两档的模型覆盖该路径）。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "gemini",
      modelId: "gemini-3-pro-image",
    }),
    ["low", "high"],
  );
  // 中转挂载的国产厂商模型走跨供应商回查命中真实档位：glm-4.7 是纯 toggle
  // 形态（单 "high" 档 + 可关），不再吃标准四档兜底。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "codex",
      requestFormat: "openai-completions",
      modelId: "glm-4.7",
    }),
    ["high"],
  );
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "claude_code",
      modelId: "glm-4.7",
    }),
    ["high"],
  );
  // DeepSeek 正式供应商只暴露 Responses 模型：Flash 与 Pro 都遵循
  // 官方 none/low/high/max 映射，并支持关闭思考。
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "deepseek",
      modelId: "deepseek-v4-flash",
    }),
    ["low", "high", "max"],
  );
  assert.equal(settings.isThinkingAlwaysOnForModel("deepseek", "deepseek-v4-flash"), false);
  assert.deepEqual(
    settings.getChatRuntimeReasoningLevelsForProvider({
      providerId: "deepseek",
      modelId: "deepseek-v4-pro",
    }),
    ["low", "high", "max"],
  );

  assert.deepEqual(
    settings.normalizeChatRuntimeControlsForProvider(
      {
        thinkingEnabled: false,
        nativeWebSearchEnabled: false,
        reasoning: "xhigh",
        reasoningByProvider: {
          gemini: "xhigh",
        },
      },
      {
        providerId: "gemini",
        modelId: "gemini-2.5-flash",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      },
    ),
    {
      thinkingEnabled: false,
      nativeWebSearchEnabled: false,
      planModeEnabled: false,
      // 读路径只钳展示值(reasoning):窄表模型的钳制绝不回写存储桶,否则会
      // 抹掉宽表模型选的表外档(旧实现正是「档位被重置」的元凶)。
      reasoning: "high",
      reasoningByProvider: {
        claude_code: "xhigh",
        codex_openai_responses: "xhigh",
        codex_openai_completions: "xhigh",
        gemini: "xhigh",
        xai: "xhigh",
        deepseek: "xhigh",
      },
      reasoningByModel: {},
    },
  );
  assert.deepEqual(
    settings.normalizeChatRuntimeControlsForProvider(
      {
        thinkingEnabled: true,
        nativeWebSearchEnabled: true,
        planModeEnabled: false,
        reasoning: "xhigh",
        reasoningByProvider: {
          codex_openai_completions: "xhigh",
        },
      },
      {
        providerId: "codex",
        requestFormat: "openai-completions",
        modelId: "qwen/qwen3-32b",
      },
    ),
    {
      thinkingEnabled: true,
      nativeWebSearchEnabled: false,
      planModeEnabled: false,
      // 目录未命中（聚合命名）走标准四档兜底：存量 xhigh 只在展示值上钳回
      // 默认 high,reasoningByProvider 原样透传。
      reasoning: "high",
      reasoningByProvider: {
        claude_code: "xhigh",
        codex_openai_responses: "xhigh",
        codex_openai_completions: "xhigh",
        gemini: "xhigh",
        xai: "xhigh",
        deepseek: "xhigh",
      },
      reasoningByModel: {},
    },
  );

  // 档位写入按 (供应商类型, 模型) 落模型桶,供应商桶保持默认不动。
  assert.deepEqual(
    settings.updateChatRuntimeControlsForProvider(
      defaults.chatRuntimeControls,
      { reasoning: "xhigh" },
      {
        providerId: "codex",
        requestFormat: "openai-responses",
        modelId: "gpt-5.2",
        baseUrl: "https://api.openai.com/v1",
      },
    ),
    {
      thinkingEnabled: true,
      nativeWebSearchEnabled: true,
      planModeEnabled: false,
      reasoning: "xhigh",
      reasoningByProvider: {
        claude_code: "high",
        codex_openai_responses: "high",
        codex_openai_completions: "high",
        gemini: "high",
        xai: "high",
        deepseek: "high",
      },
      reasoningByModel: {
        codex_openai_responses: { "gpt-5.2": "xhigh" },
      },
    },
  );
  assert.equal(
    settings.normalizeChatRuntimeControlsForProvider(
      {
        ...defaults.chatRuntimeControls,
        reasoningByProvider: {
          ...defaults.chatRuntimeControls.reasoningByProvider,
          claude_code: "xhigh",
          gemini: "low",
        },
      },
      {
        providerId: "claude_code",
        modelId: "claude-sonnet-5",
        baseUrl: "https://api.anthropic.com",
      },
    ).reasoning,
    "xhigh",
  );
  assert.equal(
    settings.normalizeChatRuntimeControlsForProvider(
      {
        ...defaults.chatRuntimeControls,
        reasoningByProvider: {
          ...defaults.chatRuntimeControls.reasoningByProvider,
          claude_code: "xhigh",
          gemini: "low",
        },
      },
      {
        providerId: "gemini",
        modelId: "gemini-2.5-flash",
        baseUrl: "https://generativelanguage.googleapis.com/v1beta",
      },
    ).reasoning,
    "low",
  );

  const normalized = settings.normalizeSettings({
    chatRuntimeControls: {
      thinkingEnabled: false,
      nativeWebSearchEnabled: false,
      reasoning: "invalid",
    },
  });
  assert.deepEqual(normalized.chatRuntimeControls, {
    thinkingEnabled: false,
    nativeWebSearchEnabled: false,
    planModeEnabled: false,
    reasoning: "high",
    reasoningByProvider: {
      claude_code: "high",
      codex_openai_responses: "high",
      codex_openai_completions: "high",
      gemini: "high",
      xai: "high",
      deepseek: "high",
    },
    reasoningByModel: {},
  });
});

test("chat reasoning levels are stored per model and never bleed across models", () => {
  const defaults = settings.getDefaultSettings();

  // 场景还原:glm-5.3-flash(表 [low,high,max] 恒开)与 claude-sonnet-5
  // (表含 xhigh)同属不同供应商桶;旧单桶方案里一边设 max/xhigh,另一边
  // 显示钳成 high 且会被回写,表现为「切会话/分屏另一栏被重置」。
  const withGlmMax = settings.updateChatRuntimeControlsForProvider(
    defaults.chatRuntimeControls,
    { reasoning: "max" },
    { providerId: "deepseek", modelId: "glm-5.3-flash" },
  );
  assert.deepEqual(withGlmMax.reasoningByModel, {
    deepseek: { "glm-5.3-flash": "max" },
  });
  // 本模型读回 max(表内档原样展示)。
  assert.equal(
    settings.normalizeChatRuntimeControlsForProvider(withGlmMax, {
      providerId: "deepseek",
      modelId: "glm-5.3-flash",
    }).reasoning,
    "max",
  );
  // 同供应商类型下的其他模型不串档:回落供应商桶默认 high。
  assert.equal(
    settings.normalizeChatRuntimeControlsForProvider(withGlmMax, {
      providerId: "deepseek",
      modelId: "deepseek-v4-flash",
    }).reasoning,
    "high",
  );
  // 另一供应商类型再写一档,互不影响。
  const withClaudeXhigh = settings.updateChatRuntimeControlsForProvider(withGlmMax, {
    reasoning: "xhigh",
  }, { providerId: "claude_code", modelId: "claude-sonnet-5" });
  assert.deepEqual(withClaudeXhigh.reasoningByModel, {
    deepseek: { "glm-5.3-flash": "max" },
    claude_code: { "claude-sonnet-5": "xhigh" },
  });
  assert.equal(
    settings.normalizeChatRuntimeControlsForProvider(withClaudeXhigh, {
      providerId: "claude_code",
      modelId: "claude-sonnet-5",
    }).reasoning,
    "xhigh",
  );
  assert.equal(
    settings.normalizeChatRuntimeControlsForProvider(withClaudeXhigh, {
      providerId: "deepseek",
      modelId: "glm-5.3-flash",
    }).reasoning,
    "max",
  );

  // 回归锁定(粘性重置):在窄表模型上只改非 reasoning 控件(如联网开关),
  // 不得触碰任何档位桶——旧实现会把当前模型表外档钳平回写。
  const webSearchToggled = settings.updateChatRuntimeControlsForProvider(
    withClaudeXhigh,
    { nativeWebSearchEnabled: false },
    { providerId: "gemini", modelId: "gemini-2.5-flash" },
  );
  assert.deepEqual(webSearchToggled.reasoningByModel, withClaudeXhigh.reasoningByModel);
  assert.equal(webSearchToggled.nativeWebSearchEnabled, false);

  // 写时钳制:菜单只会提供表内档,这里兜住过期表单——glm 表没有 xhigh,
  // 落桶值钳为默认 high,而不是存进一个永远展示不出的档。
  const clampedWrite = settings.updateChatRuntimeControlsForProvider(
    defaults.chatRuntimeControls,
    { reasoning: "xhigh" },
    { providerId: "deepseek", modelId: "glm-5.3-flash" },
  );
  assert.deepEqual(clampedWrite.reasoningByModel, {
    deepseek: { "glm-5.3-flash": "high" },
  });

  // 读取优先级:模型桶 > 供应商桶 > 全局默认。
  const withLegacyBucket = settings.normalizeChatRuntimeControlsForProvider(
    {
      ...defaults.chatRuntimeControls,
      reasoningByProvider: {
        ...defaults.chatRuntimeControls.reasoningByProvider,
        deepseek: "low",
      },
      reasoningByModel: { deepseek: { "glm-5.3-flash": "max" } },
    },
    { providerId: "deepseek", modelId: "glm-5.3-flash" },
  );
  assert.equal(withLegacyBucket.reasoning, "max");
  assert.equal(
    settings.normalizeChatRuntimeControlsForProvider(
      {
        ...defaults.chatRuntimeControls,
        reasoningByProvider: {
          ...defaults.chatRuntimeControls.reasoningByProvider,
          deepseek: "low",
        },
        reasoningByModel: { deepseek: { "glm-5.3-flash": "max" } },
      },
      { providerId: "deepseek", modelId: "deepseek-v4-flash" },
    ).reasoning,
    "low",
  );

  // 写入的 modelId 会 trim 后落桶,读取同样按 trim 后的 id 命中。
  const trimmedWrite = settings.updateChatRuntimeControlsForProvider(
    defaults.chatRuntimeControls,
    { reasoning: "low" },
    { providerId: "deepseek", modelId: "  glm-5.3-flash  " },
  );
  assert.deepEqual(trimmedWrite.reasoningByModel, {
    deepseek: { "glm-5.3-flash": "low" },
  });
  assert.equal(
    settings.normalizeChatRuntimeControlsForProvider(trimmedWrite, {
      providerId: "deepseek",
      modelId: "glm-5.3-flash",
    }).reasoning,
    "low",
  );

  // 归一化清洗:未知供应商 key、空模型 id、非法档位值一律丢弃;modelId trim。
  assert.deepEqual(
    settings.normalizeChatRuntimeControls({
      reasoningByModel: {
        deepseek: { " glm-5.3-flash ": "max", "": "low", broken: "nonsense" },
        not_a_provider: { "some-model": "high" },
      },
    }).reasoningByModel,
    { deepseek: { "glm-5.3-flash": "max" } },
  );

  // 无 modelId 的极端兜底:退回旧语义写供应商桶。此时无档位表(解析不到
  // 目录),写时钳制与读路径同规则回落默认档 high。
  const noModelFallback = settings.updateChatRuntimeControlsForProvider(
    defaults.chatRuntimeControls,
    { reasoning: "low" },
    { providerId: "deepseek" },
  );
  assert.deepEqual(noModelFallback.reasoningByModel, {});
  assert.equal(noModelFallback.reasoningByProvider.deepseek, "high");
});

test("memory model settings only keep enabled provider models", () => {
  const customProviders = [
    {
      id: "provider-1",
      name: "Provider",
      type: "codex",
      baseUrl: "https://api.openai.com/v1",
      apiKey: "key",
      models: ["gpt-5", "gpt-5.4"],
      activeModels: ["gpt-5"],
    },
  ];

  const normalized = settings.normalizeSettings({
    customProviders,
    memory: {
      organizerModel: { customProviderId: "provider-1", model: "gpt-5" },
      summaryModel: { customProviderId: "provider-1", model: "gpt-5.4" },
    },
  });

  assert.deepEqual(normalized.memory.organizerModel, {
    customProviderId: "provider-1",
    model: "gpt-5",
  });
  assert.equal(normalized.memory.summaryModel, undefined);

  const updated = settings.updateMemorySettings(normalized, {
    organizerModel: undefined,
    summaryModel: { customProviderId: "provider-1", model: "gpt-5" },
  });
  assert.equal(updated.memory.organizerModel, undefined);
  assert.deepEqual(updated.memory.summaryModel, {
    customProviderId: "provider-1",
    model: "gpt-5",
  });
});

test("memory settings drop the local organizer schedule K-brain now owns", () => {
  const defaults = settings.getDefaultSettings();
  assert.deepEqual(defaults.memory, { organizerModel: undefined, summaryModel: undefined });

  const normalized = settings.normalizeSettings({
    customProviders: [
      {
        id: "provider-1",
        name: "Provider",
        type: "codex",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "key",
        models: ["gpt-5"],
        activeModels: ["gpt-5"],
      },
    ],
    memory: {
      organizerModel: { customProviderId: "provider-1", model: "gpt-5" },
      organizerEnabled: true,
      organizerSchedule: { frequency: "weekly", timeLocal: "03:00", weekday: 1, timezone: "UTC" },
      organizerScope: "projects",
      organizerMode: "aggressive",
      organizerLastRunAt: 1,
      organizerNextRunAt: 2,
    },
  });

  assert.deepEqual(normalized.memory, {
    organizerModel: { customProviderId: "provider-1", model: "gpt-5" },
    summaryModel: undefined,
  });
});

test("gateway settings sync payload redacts provider api keys", () => {
  const appSettings = settings.normalizeSettings({
    customProviders: [
      {
        id: "provider-1",
        name: "Provider",
        type: "codex",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "secret-key",
        models: ["gpt-5"],
        activeModels: ["gpt-5"],
      },
    ],
    chatRuntimeControls: {
      thinkingEnabled: false,
      nativeWebSearchEnabled: false,
      reasoning: "low",
      reasoningByProvider: {
        claude_code: "low",
        codex_openai_responses: "minimal",
        codex_openai_completions: "high",
        gemini: "minimal",
      },
    },
    customSettings: {
      conversationTitleModel: { customProviderId: "provider-1", model: "gpt-5" },
      rightDock: {
        width: 612,
        projects: {
          "/workspace/a": {
            activeTabId: RIGHT_DOCK_TAB_IDS.tunnel,
            tabOrder: [RIGHT_DOCK_TAB_IDS.tunnel, RIGHT_DOCK_TAB_IDS.fileTree],
            tabs: {
              [RIGHT_DOCK_TAB_IDS.fileTree]: {
                id: RIGHT_DOCK_TAB_IDS.fileTree,
                kind: "fileTree",
                projectPathKey: "/workspace/a",
                createdAt: 1,
                uiState: {
                  query: "src",
                  selectedPath: "src/main.ts",
                  expandedPaths: ["", "src", "src/../bad", "src"],
                  revision: 3,
                },
              },
              [RIGHT_DOCK_TAB_IDS.tunnel]: {
                id: RIGHT_DOCK_TAB_IDS.tunnel,
                kind: "tunnel",
                projectPathKey: "/workspace/a",
                createdAt: 2,
              },
            },
            openVersion: 3,
            stateVersion: 4,
          },
          "/workspace/b": {
            activeTabId: RIGHT_DOCK_TAB_IDS.gitReview,
            tabOrder: [RIGHT_DOCK_TAB_IDS.gitReview],
            tabs: {
              [RIGHT_DOCK_TAB_IDS.gitReview]: {
                id: RIGHT_DOCK_TAB_IDS.gitReview,
                kind: "gitReview",
                projectPathKey: "/workspace/b",
                createdAt: 3,
              },
            },
            openVersion: 2,
            stateVersion: 2,
          },
        },
      },
    },
  });

  const payload = sync.buildGatewaySettingsSyncPayload(appSettings);
  assert.equal(payload.customProviders[0].apiKey, undefined);
  assert.equal(payload.customProviders[0].apiKeyConfigured, true);
  assert.equal(payload.customProviders[0].nativeWebSearchEnabled, true);
  assert.deepEqual(payload.customSettings.conversationTitleModel, {
    customProviderId: "provider-1",
    model: "gpt-5",
  });
  assert.deepEqual(payload.customSettings.chatSidebar, {
    projectsCollapsed: false,
    recentCollapsed: false,
  });
  assert.deepEqual(payload.customSettings.rightDock, {
    width: 612,
    projects: {
      "/workspace/a": {
        activeTabId: RIGHT_DOCK_TAB_IDS.tunnel,
        tabOrder: [RIGHT_DOCK_TAB_IDS.tunnel, RIGHT_DOCK_TAB_IDS.fileTree],
        tools: {
          fileTree: {
            openedAt: 1,
            uiState: {
              query: "src",
              selectedPath: "src/main.ts",
              expandedPaths: ["", "src", "src/bad"],
              showHidden: false,
              revision: 3,
            },
          },
          tunnel: {
            openedAt: 2,
          },
        },
        backgroundTasks: { opened: false, dismissedIds: [] },
        openVersion: 3,
        stateVersion: 4,
        writerId: "",
        lastUsedAt: 0,
      },
      "/workspace/b": {
        activeTabId: RIGHT_DOCK_TAB_IDS.gitReview,
        tabOrder: [RIGHT_DOCK_TAB_IDS.gitReview],
        tools: {
          gitReview: {
            openedAt: 3,
          },
        },
        backgroundTasks: { opened: false, dismissedIds: [] },
        openVersion: 2,
        stateVersion: 2,
        writerId: "",
        lastUsedAt: 0,
      },
    },
  });
  assert.deepEqual(payload.chatRuntimeControls, appSettings.chatRuntimeControls);
  assert.equal(payload.providerApiKeyUpdates, undefined);

  const updatePayload = sync.buildGatewaySettingsSyncPayload(appSettings, {
    includeProviderApiKeyUpdates: true,
  });
  assert.equal(updatePayload.customProviders[0].apiKey, undefined);
  assert.deepEqual(updatePayload.providerApiKeyUpdates, {
    "provider-1": "secret-key",
  });
});

test("gateway settings sync redacts ssh secrets and preserves configured state", () => {
  const appSettings = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          port: 2222,
          username: "deploy",
          authType: "privateKey",
          password: "ssh-password",
          privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret\n-----END OPENSSH PRIVATE KEY-----",
          privateKeyPath: "~/.ssh/id_ed25519",
          privateKeyPassphrase: "key-passphrase",
          proxy: {
            type: "http",
            url: "http://127.0.0.1",
            port: 1080,
            username: "proxy-user",
            password: "proxy-password",
          },
        },
      ],
      projectHostAssociations: {
        "/workspace/project": ["prod", "missing", "prod"],
      },
    },
    remote: {
      enableWebTerminal: true,
      enableWebSshTerminal: true,
    },
  });

  const payload = sync.buildGatewaySettingsSyncPayload(appSettings);
  assert.equal(payload.ssh.hosts[0].password, "");
  assert.equal(payload.ssh.hosts[0].privateKey, "");
  assert.equal(payload.ssh.hosts[0].privateKeyPassphrase, "");
  assert.equal(payload.ssh.hosts[0].proxy.password, "");
  assert.equal(payload.ssh.hosts[0].passwordConfigured, true);
  assert.equal(payload.ssh.hosts[0].privateKeyConfigured, true);
  assert.equal(payload.ssh.hosts[0].privateKeyPassphraseConfigured, true);
  assert.equal(payload.ssh.hosts[0].proxy.passwordConfigured, true);
  assert.deepEqual(payload.ssh.projectHostAssociations, {
    "/workspace/project": ["prod"],
  });
  assert.equal(payload.sshSecretUpdates, undefined);
  assert.deepEqual(payload.remote, {
    enableWebTerminal: true,
    enableWebSshTerminal: true,
    enableWebGit: false,
    enableWebTunnels: false,
  });

  const updatePayload = sync.buildGatewaySettingsSyncPayload(appSettings, {
    includeProviderApiKeyUpdates: true,
  });
  assert.deepEqual(updatePayload.sshSecretUpdates, {
    prod: {
      password: "ssh-password",
      privateKey: "-----BEGIN OPENSSH PRIVATE KEY-----\nsecret\n-----END OPENSSH PRIVATE KEY-----",
      privateKeyPassphrase: "key-passphrase",
      proxyPassword: "proxy-password",
    },
  });
});

test("ssh keyboard-interactive hosts normalize without credential secrets or secret updates", () => {
  const appSettings = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "kbi-prod",
          name: "Keyboard Interactive Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "keyboardInteractive",
          password: "old-password",
          passwordConfigured: true,
          privateKey: "old-key",
          privateKeyPath: "~/.ssh/id_rsa",
          privateKeyConfigured: true,
          privateKeyPassphrase: "old-passphrase",
          privateKeyPassphraseConfigured: true,
          proxy: {
            type: "http",
            url: "http://127.0.0.1",
            port: 8080,
            username: "proxy-user",
            password: "proxy-password",
          },
        },
      ],
    },
  });

  const host = appSettings.ssh.hosts[0];
  assert.equal(host.authType, "keyboardInteractive");
  assert.equal(host.password, "");
  assert.equal(host.passwordConfigured, false);
  assert.equal(host.privateKey, "");
  assert.equal(host.privateKeyPath, "");
  assert.equal(host.privateKeyConfigured, false);
  assert.equal(host.privateKeyPassphrase, "");
  assert.equal(host.privateKeyPassphraseConfigured, false);

  const payload = sync.buildGatewaySettingsSyncPayload(appSettings, {
    includeProviderApiKeyUpdates: true,
  });
  assert.deepEqual(payload.sshSecretUpdates, {
    "kbi-prod": { proxyPassword: "proxy-password" },
  });
  assert.equal(payload.ssh.hosts[0].passwordConfigured, false);
  assert.equal(payload.ssh.hosts[0].privateKeyConfigured, false);
  assert.equal(payload.ssh.hosts[0].privateKeyPassphraseConfigured, false);
  assert.equal(payload.ssh.hosts[0].proxy.password, "");
  assert.equal(payload.ssh.hosts[0].proxy.passwordConfigured, true);
});

test("ssh proxy app-proxy reuse flag normalizes strictly and defaults to false", () => {
  const appSettings = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "reuse",
          name: "Reuse",
          host: "reuse.example.com",
          authType: "password",
          proxy: { useSystemProxy: true },
        },
        {
          id: "manual",
          name: "Manual",
          host: "manual.example.com",
          authType: "password",
          proxy: { type: "http", url: "http://127.0.0.1", port: 8080, useSystemProxy: "yes" },
        },
        {
          id: "legacy",
          name: "Legacy",
          host: "legacy.example.com",
          authType: "password",
        },
      ],
    },
  });

  assert.equal(appSettings.ssh.hosts[0].proxy.useSystemProxy, true);
  // Non-boolean input must not accidentally opt a host into the app proxy.
  assert.equal(appSettings.ssh.hosts[1].proxy.useSystemProxy, false);
  assert.equal(appSettings.ssh.hosts[1].proxy.url, "http://127.0.0.1");
  assert.equal(appSettings.ssh.hosts[2].proxy.useSystemProxy, false);
});

test("legacy ssh agent hosts fall back to password auth", () => {
  const appSettings = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "legacy-agent",
          name: "Legacy Agent",
          host: "legacy.example.com",
          username: "deploy",
          authType: "agent",
        },
      ],
    },
  });

  const host = appSettings.ssh.hosts[0];
  assert.equal(host.authType, "password");
  assert.equal(host.password, "");
  assert.equal(host.passwordConfigured, false);
});

test("workspace project selection does not rewrite global system workdir or sync active project", () => {
  const resolvedSystem = settings.resolveWorkspaceProjects(
    {
      ...settings.getDefaultSettings().system,
      executionMode: "tools",
      workdir: "/default-workdir",
      workspaceProjects: [
        {
          id: "project-a",
          name: "Project A",
          path: "/project-a",
          kind: "folder",
          createdAt: 1,
          updatedAt: 1,
        },
      ],
      activeWorkspaceProjectId: "project-a",
    },
    "/default-workdir",
  );

  assert.equal(resolvedSystem.workdir, "/default-workdir");
  assert.equal(resolvedSystem.activeWorkspaceProjectId, "project-a");

  const payload = sync.buildGatewaySettingsSyncPayload(
    settings.normalizeSettings({
      system: resolvedSystem,
    }),
  );
  assert.equal(Object.hasOwn(payload.system, "activeWorkspaceProjectId"), false);
  assert.equal(payload.system.workdir, "/default-workdir");

  const synced = sync.applyGatewaySettingsSyncPayload(
    settings.normalizeSettings({
      system: resolvedSystem,
    }),
    payload,
  );
  assert.equal(synced.system.activeWorkspaceProjectId, "project-a");
});

test("gateway settings sync preserves active workspace project by path when ids differ", () => {
  const current = settings.normalizeSettings({
    system: settings.resolveWorkspaceProjects(
      {
        ...settings.getDefaultSettings().system,
        executionMode: "tools",
        workdir: "/default-workdir",
        workspaceProjects: [
          {
            id: "web-project-a",
            name: "Project A",
            path: "/project-a",
            kind: "folder",
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        activeWorkspaceProjectId: "web-project-a",
      },
      "/default-workdir",
    ),
  });
  const incoming = sync.buildGatewaySettingsSyncPayload(
    settings.normalizeSettings({
      system: settings.resolveWorkspaceProjects(
        {
          ...settings.getDefaultSettings().system,
          executionMode: "tools",
          workdir: "/default-workdir",
          workspaceProjects: [
            {
              id: "desktop-project-a",
              name: "Project A",
              path: "/project-a",
              kind: "folder",
              createdAt: 2,
              updatedAt: 2,
            },
          ],
        },
        "/default-workdir",
      ),
    }),
  );

  const synced = sync.applyGatewaySettingsSyncPayload(current, incoming);

  assert.equal(synced.system.activeWorkspaceProjectId, "desktop-project-a");
});

test("normalizes right dock from current settings", () => {
  const currentShape = settings.normalizeSettings({
    customSettings: {
      rightDock: {
        width: 544,
        projects: {
          " /workspace/app ": {
            activeTabId: "missing",
            tabOrder: [
              "terminal-2",
              "",
              "terminal-1",
              "terminal-2",
              "x".repeat(200),
              RIGHT_DOCK_TAB_IDS.fileTree,
            ],
            tabs: {
              "terminal-1": {
                id: "terminal-1",
                kind: "terminal",
                projectPathKey: "/workspace/app",
                title: " Terminal 1 ",
                createdAt: 2,
                params: {
                  sessionId: "terminal-1",
                },
              },
              "terminal-2": {
                id: "terminal-2",
                kind: "terminal",
                projectPathKey: "/workspace/app",
                createdAt: 1,
              },
              [RIGHT_DOCK_TAB_IDS.fileTree]: {
                id: RIGHT_DOCK_TAB_IDS.fileTree,
                kind: "fileTree",
                projectPathKey: "/workspace/app",
                createdAt: 3,
                uiState: {
                  query: "src",
                  selectedPath: "src/../main.ts",
                  expandedPaths: ["", "src", "src\\components", "src"],
                  revision: 4,
                  stateVersion: 5,
                },
              },
              invalid: {
                id: "invalid",
                kind: "fileTree",
                projectPathKey: "/workspace/other",
                createdAt: 4,
              },
            },
            openVersion: 6,
            stateVersion: 7,
          },
          " ": {
            tabOrder: ["ignored"],
            tabs: {},
          },
        },
      },
    },
  });

  assert.equal(currentShape.customSettings.rightDock.width, 544);
  assert.deepEqual(Object.keys(currentShape.customSettings.rightDock.projects), [
    "/workspace/app",
  ]);
  assert.deepEqual(currentShape.customSettings.rightDock.projects["/workspace/app"], {
    // Unknown active ids are user intent (e.g. a session not loaded yet) and
    // must never be reset by normalization.
    activeTabId: "missing",
    // Terminal session ids stay in tabOrder even though terminal tabs are now
    // derived from live sessions instead of persisted entries.
    tabOrder: ["terminal-2", "terminal-1", RIGHT_DOCK_TAB_IDS.fileTree],
    tools: {
      fileTree: {
        openedAt: 3,
        uiState: {
          query: "src",
          selectedPath: "src/main.ts",
          expandedPaths: ["", "src", "src/components"],
          showHidden: false,
          revision: 4,
        },
      },
    },
    backgroundTasks: { opened: false, dismissedIds: [] },
    openVersion: 6,
    stateVersion: 7,
    writerId: "",
    lastUsedAt: 0,
  });
});

test("opens right dock singleton tabs and updates file tree state per project", () => {
  const base = settings.normalizeSettings({});
  const opened = settings.openRightDockSingletonTab(base, "/workspace/app", "gitReview");
  const openedState = settings.getRightDockProjectState(
    opened.customSettings,
    "/workspace/app",
  );

  assert.equal(openedState.activeTabId, RIGHT_DOCK_TAB_IDS.gitReview);
  assert.deepEqual(openedState.tabOrder, [RIGHT_DOCK_TAB_IDS.gitReview]);
  assert.deepEqual(Object.keys(openedState.tools), ["gitReview"]);
  assert.equal(typeof openedState.tools.gitReview.openedAt, "number");
  assert.ok(openedState.tools.gitReview.openedAt > 0);
  assert.equal(openedState.openVersion, 1);
  assert.equal(openedState.stateVersion, 1);
  assert.equal(openedState.writerId, settings.getRightDockWriterId());
  assert.ok(openedState.lastUsedAt > 0);

  const updated = settings.updateRightDockFileTreeState(opened, "/workspace/app", {
    query: "x".repeat(250),
    selectedPath: "src/../main.ts",
    expandedPaths: ["", "src", "src/../bad", "src\\components", "src"],
    showHidden: true,
    bumpRevision: true,
  });
  const updatedState = settings.getRightDockProjectState(
    updated.customSettings,
    "/workspace/app",
  );

  assert.equal(updatedState.activeTabId, RIGHT_DOCK_TAB_IDS.gitReview);
  assert.deepEqual(updatedState.tabOrder, [
    RIGHT_DOCK_TAB_IDS.gitReview,
    RIGHT_DOCK_TAB_IDS.fileTree,
  ]);
  assert.deepEqual(settings.getRightDockFileTreeState(updated.customSettings, "/workspace/app"), {
    query: "x".repeat(200),
    selectedPath: "src/main.ts",
    expandedPaths: ["", "src", "src/bad", "src/components"],
    showHidden: true,
    revision: 1,
  });
  assert.equal(updatedState.openVersion, 1);
  assert.equal(updatedState.stateVersion, 2);

  const activated = settings.openRightDockSingletonTab(updated, "/workspace/app", "fileTree");
  const activatedState = settings.getRightDockProjectState(
    activated.customSettings,
    "/workspace/app",
  );
  assert.equal(activatedState.activeTabId, RIGHT_DOCK_TAB_IDS.fileTree);
  assert.equal(activatedState.openVersion, 1);
  assert.equal(activatedState.stateVersion, 3);
  assert.equal(
    settings.isRightDockSingletonTabOpen(activated.customSettings, "/workspace/app", "fileTree"),
    true,
  );
});

test("removes right dock state when a workspace project is deleted", () => {
  const base = settings.normalizeSettings({
    ssh: {
      hosts: [
        { id: "host-a", host: "example.com", username: "me" },
        { id: "host-b", host: "example.org", username: "me" },
      ],
      projectHostAssociations: {
        "/workspace/app": ["host-a"],
        "/workspace/other": ["host-b"],
      },
    },
    customSettings: {
      rightDock: {
        projects: {
          "/workspace/app": {
            activeTabId: RIGHT_DOCK_TAB_IDS.fileTree,
            tabOrder: ["terminal-a", RIGHT_DOCK_TAB_IDS.fileTree],
            tabs: {
              "terminal-a": {
                id: "terminal-a",
                kind: "terminal",
                projectPathKey: "/workspace/app",
                createdAt: 1,
              },
              [RIGHT_DOCK_TAB_IDS.fileTree]: {
                id: RIGHT_DOCK_TAB_IDS.fileTree,
                kind: "fileTree",
                projectPathKey: "/workspace/app",
                createdAt: 2,
              },
            },
            openVersion: 3,
            stateVersion: 4,
          },
          "/workspace/other": {
            activeTabId: RIGHT_DOCK_TAB_IDS.gitReview,
            tabOrder: [RIGHT_DOCK_TAB_IDS.gitReview],
            tabs: {
              [RIGHT_DOCK_TAB_IDS.gitReview]: {
                id: RIGHT_DOCK_TAB_IDS.gitReview,
                kind: "gitReview",
                projectPathKey: "/workspace/other",
                createdAt: 3,
              },
            },
            openVersion: 5,
            stateVersion: 6,
          },
        },
      },
    },
  });

  const cleaned = settings.removeRightDockProjectState(base, "/workspace/app");

  assert.deepEqual(cleaned.ssh.projectHostAssociations, {
    "/workspace/other": ["host-b"],
  });
  const tombstone = cleaned.customSettings.rightDock.projects["/workspace/app"];
  assert.deepEqual(tombstone.tabOrder, []);
  assert.deepEqual(tombstone.tools, {});
  assert.equal(tombstone.activeTabId, undefined);
  assert.equal(tombstone.openVersion, 4);
  assert.equal(tombstone.stateVersion, 5);
  assert.equal(tombstone.writerId, settings.getRightDockWriterId());
  assert.equal(typeof tombstone.lastUsedAt, "number");
  assert.ok(tombstone.lastUsedAt > 0);
  assert.deepEqual(cleaned.customSettings.rightDock.projects["/workspace/other"].tabOrder, [
    RIGHT_DOCK_TAB_IDS.gitReview,
  ]);
  assert.equal(settings.removeRightDockProjectState(cleaned, "/workspace/app"), cleaned);
});

test("settings reload uses persisted right dock state only", () => {
  const reloaded = settings.normalizeSettings({
    locale: "en-US",
    customSettings: {
      rightDock: {
        width: 720,
        projects: {
          "/workspace/app": {
            activeTabId: "terminal-1",
            tabOrder: ["terminal-1"],
            tools: {},
            openVersion: 1,
            stateVersion: 1,
          },
        },
      },
    },
  });

  assert.equal(reloaded.locale, "en-US");
  assert.equal(reloaded.customSettings.rightDock.width, 720);
  const project = reloaded.customSettings.rightDock.projects["/workspace/app"];
  // Terminal tabs are derived from live sessions; only the session id order,
  // the active id, and the version bookkeeping are persisted.
  assert.deepEqual(project.tabOrder, ["terminal-1"]);
  assert.equal(project.activeTabId, "terminal-1");
  assert.deepEqual(project.tools, {});
  assert.equal(project.openVersion, 1);
  assert.equal(project.stateVersion, 1);
  // A tools-less bucket without a timestamp starts its tombstone clock at now.
  assert.ok(project.lastUsedAt > 0);
  assert.ok(project.lastUsedAt <= Date.now());
});

test("gateway settings sync keeps right dock width local and syncs project state", () => {
  const current = settings.normalizeSettings({
    customSettings: {
      chatTranscript: { width: 920, expandProcessByDefault: true, showDetailedProgress: true },
      rightDock: {
        width: 612,
        projects: {
          "/desktop/project": {
            activeTabId: "desktop-terminal",
            tabOrder: ["desktop-terminal"],
            tabs: {
              "desktop-terminal": {
                id: "desktop-terminal",
                kind: "terminal",
                projectPathKey: "/desktop/project",
                createdAt: 1,
              },
            },
            openVersion: 1,
            stateVersion: 1,
          },
          "/shared/project": {
            activeTabId: RIGHT_DOCK_TAB_IDS.fileTree,
            tabOrder: [RIGHT_DOCK_TAB_IDS.fileTree],
            tabs: {
              [RIGHT_DOCK_TAB_IDS.fileTree]: {
                id: RIGHT_DOCK_TAB_IDS.fileTree,
                kind: "fileTree",
                projectPathKey: "/shared/project",
                createdAt: 2,
                uiState: {
                  query: "desktop",
                  selectedPath: "desktop.ts",
                  expandedPaths: ["", "src"],
                  showHidden: true,
                  revision: 1,
                  stateVersion: 3,
                },
              },
            },
            openVersion: 2,
            stateVersion: 3,
          },
        },
      },
    },
  });
  const incoming = settings.normalizeSettings({
    customSettings: {
      chatTranscript: { width: 1100, expandProcessByDefault: false, showDetailedProgress: false },
      rightDock: {
        width: 360,
        projects: {
          "/web/project": {
            activeTabId: "web-terminal",
            tabOrder: ["web-terminal"],
            tabs: {
              "web-terminal": {
                id: "web-terminal",
                kind: "terminal",
                projectPathKey: "/web/project",
                createdAt: 3,
              },
            },
            openVersion: 2,
            stateVersion: 2,
          },
          "/shared/project": {
            activeTabId: RIGHT_DOCK_TAB_IDS.fileTree,
            tabOrder: [RIGHT_DOCK_TAB_IDS.fileTree],
            tabs: {
              [RIGHT_DOCK_TAB_IDS.fileTree]: {
                id: RIGHT_DOCK_TAB_IDS.fileTree,
                kind: "fileTree",
                projectPathKey: "/shared/project",
                createdAt: 4,
                uiState: {
                  query: "web",
                  selectedPath: "web.ts",
                  expandedPaths: ["", "packages"],
                  revision: 2,
                  stateVersion: 2,
                },
              },
            },
            openVersion: 5,
            stateVersion: 2,
          },
        },
      },
    },
  });

  const payload = sync.buildGatewaySettingsSyncPayload(incoming);
  const synced = sync.applyGatewaySettingsSyncPayload(current, payload);

  assert.equal(payload.customSettings.chatTranscript.width, 768);
  assert.equal(synced.customSettings.chatTranscript.width, 920);
  assert.equal(payload.customSettings.chatTranscript.expandProcessByDefault, false);
  assert.equal(synced.customSettings.chatTranscript.expandProcessByDefault, true);
  assert.equal(payload.customSettings.chatTranscript.showDetailedProgress, false);
  assert.equal(synced.customSettings.chatTranscript.showDetailedProgress, true);
  assert.equal(synced.customSettings.rightDock.width, 612);
  assert.deepEqual(Object.keys(synced.customSettings.rightDock.projects).sort(), [
    "/desktop/project",
    "/shared/project",
    "/web/project",
  ]);
  assert.deepEqual(
    settings.getRightDockFileTreeState(synced.customSettings, "/shared/project"),
    {
      query: "desktop",
      selectedPath: "desktop.ts",
      expandedPaths: ["", "src"],
      showHidden: true,
      revision: 1,
    },
  );
  assert.equal(synced.customSettings.rightDock.projects["/shared/project"].openVersion, 5);
  assert.equal(synced.customSettings.rightDock.projects["/shared/project"].stateVersion, 3);
});

test("gateway settings sync uses right dock tombstones for deleted projects", () => {
  const deletedProjectLocal = settings.removeRightDockProjectState(
    settings.normalizeSettings({
      customSettings: {
        rightDock: {
          projects: {
            "/workspace/deleted": {
              activeTabId: RIGHT_DOCK_TAB_IDS.tunnel,
              tabOrder: [RIGHT_DOCK_TAB_IDS.tunnel],
              tabs: {
                [RIGHT_DOCK_TAB_IDS.tunnel]: {
                  id: RIGHT_DOCK_TAB_IDS.tunnel,
                  kind: "tunnel",
                  projectPathKey: "/workspace/deleted",
                  createdAt: 1,
                },
              },
              openVersion: 4,
              stateVersion: 4,
            },
          },
        },
      },
    }),
    "/workspace/deleted",
  );

  const staleSynced = sync.applyGatewaySettingsSyncPayload(deletedProjectLocal, {
    customSettings: {
      rightDock: {
        projects: {
          "/workspace/deleted": {
            activeTabId: RIGHT_DOCK_TAB_IDS.tunnel,
            tabOrder: [RIGHT_DOCK_TAB_IDS.tunnel],
            tabs: {
              [RIGHT_DOCK_TAB_IDS.tunnel]: {
                id: RIGHT_DOCK_TAB_IDS.tunnel,
                kind: "tunnel",
                projectPathKey: "/workspace/deleted",
                createdAt: 1,
              },
            },
            openVersion: 4,
            stateVersion: 4,
          },
        },
      },
    },
  });

  const tombstone = staleSynced.customSettings.rightDock.projects["/workspace/deleted"];
  assert.deepEqual(tombstone.tabOrder, []);
  assert.deepEqual(tombstone.tools, {});
  assert.equal(tombstone.activeTabId, undefined);
  assert.equal(tombstone.openVersion, 5);
  assert.equal(tombstone.stateVersion, 5);
  assert.equal(tombstone.writerId, settings.getRightDockWriterId());
  assert.ok(tombstone.lastUsedAt > 0);

  const newerSynced = sync.applyGatewaySettingsSyncPayload(staleSynced, {
    customSettings: {
      rightDock: {
        projects: {
          "/workspace/deleted": {
            activeTabId: RIGHT_DOCK_TAB_IDS.tunnel,
            tabOrder: [RIGHT_DOCK_TAB_IDS.tunnel],
            tabs: {
              [RIGHT_DOCK_TAB_IDS.tunnel]: {
                id: RIGHT_DOCK_TAB_IDS.tunnel,
                kind: "tunnel",
                projectPathKey: "/workspace/deleted",
                createdAt: 2,
              },
            },
            openVersion: 6,
            stateVersion: 6,
          },
        },
      },
    },
  });

  assert.equal(
    newerSynced.customSettings.rightDock.projects["/workspace/deleted"].activeTabId,
    RIGHT_DOCK_TAB_IDS.tunnel,
  );
});

test("gateway settings sync keeps newer project conversation activity", () => {
  const current = settings.normalizeSettings({
    system: {
      ...settings.getDefaultSettings().system,
      workdir: "/default-workdir",
      workspaceProjects: [
        {
          id: "project-a",
          name: "Project A",
          path: "/project-a",
          kind: "folder",
          createdAt: 1,
          updatedAt: 1,
          lastConversationAt: 1_700_000_000_900,
        },
      ],
    },
  });
  const incoming = sync.buildGatewaySettingsSyncPayload(
    settings.normalizeSettings({
      system: {
        ...settings.getDefaultSettings().system,
        workdir: "/default-workdir",
        workspaceProjects: [
          {
            id: "project-a",
            name: "Project A",
            path: "/project-a",
            kind: "folder",
            createdAt: 1,
            updatedAt: 1,
            lastConversationAt: 1_700_000_000_100,
          },
        ],
      },
    }),
  );

  const synced = sync.applyGatewaySettingsSyncPayload(current, incoming);

  assert.equal(
    synced.system.workspaceProjects.find((item) => item.id === "project-a")?.lastConversationAt,
    1_700_000_000_900,
  );
});

test("gateway settings sync applies redacted providers without clearing local api keys", () => {
  const current = settings.normalizeSettings({
    customProviders: [
      {
        id: "provider-1",
        name: "Provider",
        type: "codex",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "old-key",
        models: ["gpt-5"],
        activeModels: ["gpt-5"],
      },
    ],
  });

  const redacted = sync.applyGatewaySettingsSyncPayload(current, {
    customProviders: [
      {
        id: "provider-1",
        name: "Renamed",
        type: "codex",
        baseUrl: "https://api.openai.com/v1",
        apiKeyConfigured: true,
        nativeWebSearchEnabled: false,
        models: ["gpt-5.4"],
        activeModels: ["gpt-5.4"],
      },
    ],
    chatRuntimeControls: {
      thinkingEnabled: false,
      nativeWebSearchEnabled: false,
      reasoning: "xhigh",
      reasoningByProvider: {
        claude_code: "xhigh",
        codex_openai_responses: "minimal",
        codex_openai_completions: "high",
        gemini: "xhigh",
      },
    },
    customSettings: {
      conversationTitleModel: { customProviderId: "provider-1", model: "gpt-5.4" },
    },
  });
  assert.equal(redacted.customProviders[0].name, "Renamed");
  assert.equal(redacted.customProviders[0].apiKey, "old-key");
  assert.equal(redacted.customProviders[0].nativeWebSearchEnabled, false);
  assert.equal(redacted.chatRuntimeControls.thinkingEnabled, false);
  assert.equal(redacted.chatRuntimeControls.nativeWebSearchEnabled, false);
  assert.equal(redacted.chatRuntimeControls.reasoning, "xhigh");
  assert.equal(redacted.chatRuntimeControls.reasoningByProvider.claude_code, "xhigh");
  assert.equal(redacted.chatRuntimeControls.reasoningByProvider.codex_openai_responses, "minimal");
  // gateway sync 没有 model 上下文，无法按 provider 钳制，保留传入的原始合法档位。
  assert.equal(redacted.chatRuntimeControls.reasoningByProvider.gemini, "xhigh");
  assert.deepEqual(redacted.customSettings.conversationTitleModel, {
    customProviderId: "provider-1",
    model: "gpt-5.4",
  });

  const updated = sync.applyGatewaySettingsSyncPayload(current, {
    customProviders: [
      {
        id: "provider-1",
        name: "Provider",
        type: "codex",
        baseUrl: "https://api.openai.com/v1",
        apiKeyConfigured: true,
        models: ["gpt-5"],
        activeModels: ["gpt-5"],
      },
    ],
    providerApiKeyUpdates: {
      "provider-1": "new-key",
    },
  });
  assert.equal(updated.customProviders[0].apiKey, "new-key");
});

test("gateway settings sync applies redacted ssh hosts without clearing local secrets", () => {
  const current = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "privateKey",
          password: "old-password",
          privateKey: "old-key",
          privateKeyPassphrase: "old-passphrase",
          proxy: {
            password: "old-proxy-password",
          },
        },
      ],
      projectHostAssociations: {
        "/workspace/project": ["prod"],
      },
    },
  });

  const redacted = sync.applyGatewaySettingsSyncPayload(current, {
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Renamed Production",
          host: "prod.internal",
          username: "ubuntu",
          authType: "privateKey",
          passwordConfigured: true,
          privateKeyConfigured: true,
          privateKeyPassphraseConfigured: true,
          proxy: {
            passwordConfigured: true,
          },
        },
      ],
      projectHostAssociations: {
        "/workspace/other": ["prod"],
      },
    },
  });
  assert.equal(redacted.ssh.hosts[0].name, "Renamed Production");
  assert.equal(redacted.ssh.hosts[0].password, "old-password");
  assert.equal(redacted.ssh.hosts[0].privateKey, "old-key");
  assert.equal(redacted.ssh.hosts[0].privateKeyPassphrase, "old-passphrase");
  assert.equal(redacted.ssh.hosts[0].proxy.password, "old-proxy-password");
  assert.equal(redacted.ssh.hosts[0].privateKeyPassphraseConfigured, true);
  assert.deepEqual(redacted.ssh.projectHostAssociations, {
    "/workspace/other": ["prod"],
  });

  const updated = sync.applyGatewaySettingsSyncPayload(current, {
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "privateKey",
          passwordConfigured: true,
          privateKeyConfigured: true,
          privateKeyPassphraseConfigured: true,
          proxy: {
            passwordConfigured: true,
          },
        },
      ],
    },
    sshSecretUpdates: {
      prod: {
        password: "new-password",
        privateKey: "new-key",
        privateKeyPassphrase: "new-passphrase",
        proxyPassword: "new-proxy-password",
      },
    },
  });
  assert.equal(updated.ssh.hosts[0].password, "new-password");
  assert.equal(updated.ssh.hosts[0].privateKey, "new-key");
  assert.equal(updated.ssh.hosts[0].privateKeyPassphrase, "new-passphrase");
  assert.equal(updated.ssh.hosts[0].proxy.password, "new-proxy-password");
});

test("gateway settings update payload omits unchanged empty ssh hosts for non-ssh updates", () => {
  const desktop = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "password",
        },
      ],
      projectHostAssociations: {
        "/workspace/project": ["prod"],
      },
    },
  });
  const staleWeb = settings.normalizeSettings({
    ssh: {
      hosts: [],
      projectHostAssociations: {},
    },
  });
  const nextWeb = settings.openRightDockSingletonTab(
    staleWeb,
    "/workspace/project",
    "sshTunnel",
  );

  const update = sync.buildGatewaySettingsSyncUpdatePayload(staleWeb, nextWeb, {
    includeProviderApiKeyUpdates: true,
  });

  assert.equal(Object.hasOwn(update, "ssh"), false);
  assert.equal(Object.hasOwn(update, "customSettings"), true);

  const merged = sync.applyGatewaySettingsSyncPayload(desktop, update);
  assert.deepEqual(
    merged.ssh.hosts.map((host) => host.id),
    ["prod"],
  );
  assert.deepEqual(merged.ssh.projectHostAssociations, {
    "/workspace/project": ["prod"],
  });
  assert.equal(
    settings.isRightDockSingletonTabOpen(
      merged.customSettings,
      "/workspace/project",
      "sshTunnel",
    ),
    true,
  );
});

test("gateway settings update payload uses sshPatch when hosts are explicitly deleted", () => {
  const current = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "password",
        },
      ],
      projectHostAssociations: {
        "/workspace/project": ["prod"],
      },
    },
  });
  const deleted = settings.updateSsh(current, {
    hosts: [],
    projectHostAssociations: {},
  });

  const update = sync.buildGatewaySettingsSyncUpdatePayload(current, deleted, {
    includeProviderApiKeyUpdates: true,
  });

  assert.equal(Object.hasOwn(update, "ssh"), false);
  assert.deepEqual(update.sshPatch.hostChanges, [
    {
      id: "prod",
      before: {
        ...current.ssh.hosts[0],
        password: "",
        passwordConfigured: false,
        privateKey: "",
        privateKeyConfigured: false,
        privateKeyPassphrase: "",
        privateKeyPassphraseConfigured: false,
        proxy: {
          type: "socks5",
          url: "",
          port: 0,
          username: "",
          password: "",
          passwordConfigured: false,
          useSystemProxy: false,
        },
      },
      after: null,
    },
  ]);
  assert.deepEqual(update.sshPatch.projectAssociationChanges, [
    {
      pathKey: "/workspace/project",
      before: ["prod"],
      after: [],
    },
  ]);
});

test("gateway settings update payload uses sshSecretUpdates for secret-only ssh updates", () => {
  const current = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "password",
          password: "old-password",
        },
      ],
    },
  });
  const next = settings.normalizeSettings({
    ...current,
    ssh: {
      ...current.ssh,
      hosts: [
        {
          ...current.ssh.hosts[0],
          password: "new-password",
        },
      ],
    },
  });

  const update = sync.buildGatewaySettingsSyncUpdatePayload(current, next, {
    includeProviderApiKeyUpdates: true,
  });

  assert.equal(Object.hasOwn(update, "ssh"), false);
  assert.deepEqual(update.sshPatch, {});
  assert.deepEqual(update.sshSecretUpdates, {
    prod: {
      password: "new-password",
    },
  });

  const merged = sync.applyGatewaySettingsSyncPayload(current, update);
  assert.equal(merged.ssh.hosts[0].password, "new-password");
});

test("gateway settings update payload omits unchanged ssh secrets", () => {
  const current = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "password",
          password: "prod-password",
        },
        {
          id: "staging",
          name: "Staging",
          host: "staging.example.com",
          username: "deploy",
          authType: "password",
          password: "staging-password",
        },
      ],
    },
  });
  const next = settings.normalizeSettings({
    ...current,
    ssh: {
      ...current.ssh,
      hosts: [
        {
          ...current.ssh.hosts[0],
          host: "prod.internal",
        },
        current.ssh.hosts[1],
      ],
    },
  });

  const update = sync.buildGatewaySettingsSyncUpdatePayload(current, next, {
    includeProviderApiKeyUpdates: true,
  });

  assert.equal(Object.hasOwn(update, "ssh"), false);
  assert.equal(update.sshSecretUpdates, undefined);
  assert.equal(update.sshPatch.hostChanges.length, 1);
  assert.equal(update.sshPatch.hostChanges[0].id, "prod");
});

test("gateway settings update payload sends empty ssh secret updates when secrets are cleared", () => {
  const current = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "password",
          password: "old-password",
        },
      ],
    },
  });
  const next = settings.normalizeSettings({
    ...current,
    ssh: {
      ...current.ssh,
      hosts: [
        {
          ...current.ssh.hosts[0],
          password: "",
          passwordConfigured: false,
        },
      ],
    },
  });

  const update = sync.buildGatewaySettingsSyncUpdatePayload(current, next, {
    includeProviderApiKeyUpdates: true,
  });

  assert.equal(Object.hasOwn(update, "ssh"), false);
  assert.deepEqual(update.sshSecretUpdates, {
    prod: {
      password: "",
    },
  });

  const merged = sync.applyGatewaySettingsSyncPayload(current, update);
  assert.equal(merged.ssh.hosts[0].password, "");
  assert.equal(merged.ssh.hosts[0].passwordConfigured, false);
});

test("gateway settings update payload clears redacted configured ssh secrets", () => {
  const current = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "password",
          password: "",
          passwordConfigured: true,
        },
      ],
    },
  });
  const next = settings.normalizeSettings({
    ...current,
    ssh: {
      ...current.ssh,
      hosts: [
        {
          ...current.ssh.hosts[0],
          passwordConfigured: false,
        },
      ],
    },
  });

  const update = sync.buildGatewaySettingsSyncUpdatePayload(current, next, {
    includeProviderApiKeyUpdates: true,
  });

  assert.deepEqual(update.sshSecretUpdates, {
    prod: {
      password: "",
    },
  });
});

test("web storage redaction clears api keys but keeps configured state", () => {
  const appSettings = settings.normalizeSettings({
    customProviders: [
      {
        id: "provider-1",
        name: "Provider",
        type: "codex",
        baseUrl: "https://api.openai.com/v1",
        apiKey: "secret-key",
        models: ["gpt-5"],
        activeModels: ["gpt-5"],
      },
    ],
  });

  const redacted = sync.redactSettingsForWebStorage(appSettings);
  assert.equal(redacted.customProviders[0].apiKey, "");
  assert.equal(redacted.customProviders[0].apiKeyConfigured, true);
});

test("web storage redaction clears ssh secrets but keeps configured state", () => {
  const appSettings = settings.normalizeSettings({
    ssh: {
      hosts: [
        {
          id: "prod",
          name: "Production",
          host: "prod.example.com",
          username: "deploy",
          authType: "privateKey",
          password: "ssh-password",
          privateKey: "ssh-key",
          privateKeyPassphrase: "ssh-passphrase",
          proxy: {
            password: "proxy-password",
          },
        },
      ],
    },
  });

  const redacted = sync.redactSettingsForWebStorage(appSettings);
  assert.equal(redacted.ssh.hosts[0].password, "");
  assert.equal(redacted.ssh.hosts[0].privateKey, "");
  assert.equal(redacted.ssh.hosts[0].privateKeyPassphrase, "");
  assert.equal(redacted.ssh.hosts[0].proxy.password, "");
  assert.equal(redacted.ssh.hosts[0].passwordConfigured, true);
  assert.equal(redacted.ssh.hosts[0].privateKeyConfigured, true);
  assert.equal(redacted.ssh.hosts[0].privateKeyPassphraseConfigured, true);
  assert.equal(redacted.ssh.hosts[0].proxy.passwordConfigured, true);
});

test("only one agent prompt template remains enabled after normalization", () => {
  const agents = settings.normalizeAgentPromptTemplates([
    { id: "a", name: "A", prompt: "Prompt A", enabled: true },
    { id: "b", name: "B", prompt: "Prompt B", enabled: true },
    { id: "c", name: "C", prompt: "Prompt C", enabled: false },
  ]);

  assert.deepEqual(
    agents.map((agent) => [agent.id, agent.enabled]),
    [
      ["a", true],
      ["b", false],
      ["c", false],
    ],
  );
});

test("effective prompts append or replace project prompts after the active global template", () => {
  const appSettings = settings.normalizeSettings({
    agents: [
      { id: "a", name: "A", prompt: "Global A", enabled: true },
      { id: "b", name: "B", prompt: "Global B", enabled: true },
      { id: "c", name: "C", prompt: "Disabled", enabled: false },
    ],
    system: {
      workspaceResourceSettings: {
        "/repo/append": {
          projectPrompt: "Project append",
          projectPromptStrategy: "append",
          stateVersion: 1,
          writerId: "test",
          updatedAt: 1,
        },
        "/repo/replace": {
          projectPrompt: "Project replace",
          projectPromptStrategy: "replace",
          stateVersion: 1,
          writerId: "test",
          updatedAt: 1,
        },
      },
    },
  });

  assert.equal(
    settings.resolveEffectivePromptSettings(appSettings, "/repo/append").prompt,
    "Global A\n\nProject append",
  );
  assert.equal(
    settings.resolveEffectivePromptSettings(appSettings, "/repo/replace").prompt,
    "Project replace",
  );
  assert.equal(
    settings.resolveEffectivePromptSettings(appSettings, "/repo/unconfigured").prompt,
    "Global A",
  );
});

test("project prompt updates preserve workspace Skill and MCP configuration", () => {
  const initial = settings.normalizeSettings({
    system: {
      workspaceResourceSettings: {
        "/repo": {
          mode: "custom",
          skillNames: ["skill-a"],
          mcpServerIds: ["mcp-a"],
          stateVersion: 2,
          writerId: "test",
          updatedAt: 1,
        },
      },
    },
  });
  const updated = settings.updateWorkspacePromptSettings(initial, "/repo", {
    projectPrompt: "Project",
    projectPromptStrategy: "replace",
  });
  const entry = updated.system.workspaceResourceSettings["/repo"];

  assert.equal(entry.mode, "custom");
  assert.deepEqual(entry.skillNames, ["skill-a"]);
  assert.deepEqual(entry.mcpServerIds, ["mcp-a"]);
  assert.equal(entry.projectPrompt, "Project");
  assert.equal(entry.projectPromptStrategy, "replace");
});

test("mcp and remote settings normalize transport, selection, ports, and tokens", () => {
  const mcp = settings.normalizeMcpSettings({
    servers: [
      { id: "server-a", description: " Search project docs ", docsUrl: " https://github.com/acme/docs-mcp ", enabled: true, transport: "http", url: " https://mcp.example.com ", timeoutMs: "-1" },
      { id: "server-b", description: "   ", docsUrl: "   ", enabled: false, transport: "bad", command: " node ", args: [" server.js ", ""] },
    ],
    selected: ["server-b", "missing", "server-b", "server-a"],
  });

  assert.deepEqual(mcp.selected, ["server-b", "server-a"]);
  assert.equal(mcp.servers[0].transport, "http");
  assert.equal(mcp.servers[0].description, "Search project docs");
  assert.equal(mcp.servers[0].docsUrl, "https://github.com/acme/docs-mcp");
  assert.equal(mcp.servers[0].timeoutMs, 60_000);
  assert.equal(mcp.servers[1].transport, "stdio");
  assert.equal(mcp.servers[1].description, undefined);
  assert.equal(mcp.servers[1].docsUrl, undefined);
  assert.deepEqual(mcp.servers[1].args, ["server.js"]);

  const remote = settings.normalizeRemoteSettings({
    enabled: true,
    gatewayUrl: " http:/127.0.0.1:8787/ ",
    gatewayPort: "0",
    token: " secret ",
    agentId: " agent-550e8400-e29b-41d4-a716-446655440000 ",
    autoReconnect: false,
    heartbeatInterval: "15.8",
    enableWebSshTerminal: true,
  });

  assert.equal(remote.gatewayUrl, "http://127.0.0.1:8787");
  assert.equal(remote.gatewayPort, 443);
  assert.equal(remote.token, "secret");
  assert.equal(remote.agentId, "agent-550e8400-e29b-41d4-a716-446655440000");
  assert.equal(remote.autoReconnect, false);
  assert.equal(remote.heartbeatInterval, 15);
  assert.equal(remote.enableWebSshTerminal, true);

  const remoteWithOversizedPort = settings.normalizeRemoteSettings({
    gatewayPort: "70000",
  });
  assert.equal(remoteWithOversizedPort.gatewayPort, 65_535);
});

test("mcp auth config keeps oauth with trimmed fields and drops none/invalid shapes", () => {
  const oauth = settings.normalizeMcpServerConfig({
    id: "srv",
    enabled: true,
    transport: "http",
    url: "https://mcp.example.com/mcp",
    auth: { type: "oauth", scope: " mcp.read mcp.write ", clientId: " cid " },
  });
  assert.deepEqual(oauth.auth, { type: "oauth", scope: "mcp.read mcp.write", clientId: "cid" });

  const oauthBare = settings.normalizeMcpServerConfig({
    id: "srv",
    enabled: true,
    transport: "http",
    url: "https://mcp.example.com/mcp",
    auth: { type: "oauth", scope: "  ", clientId: "" },
  });
  assert.deepEqual(oauthBare.auth, { type: "oauth" });

  // "none"/未知/非对象 一律不落壳对象——旧配置形态零变化。
  for (const auth of [{ type: "none" }, { type: "basic" }, "oauth", 42, null, undefined]) {
    const normalized = settings.normalizeMcpServerConfig({
      id: "srv",
      enabled: true,
      transport: "http",
      url: "https://mcp.example.com/mcp",
      auth,
    });
    assert.equal(normalized.auth, undefined);
    assert.ok(!("auth" in normalized));
  }
});

test("font scale settings normalize invalid values to 1 and clamp out-of-range values", () => {
  const defaults = settings.normalizeFontScaleSettings(undefined);
  assert.deepEqual(defaults, { sidebar: 1, chat: 1, rightDock: 1, settings: 1 });

  const normalized = settings.normalizeFontScaleSettings({
    sidebar: "big",
    chat: 2.5,
    rightDock: 0.5,
  });
  assert.deepEqual(normalized, { sidebar: 1, chat: 1.4, rightDock: 0.8, settings: 1 });

  const kept = settings.normalizeFontScaleSettings({ sidebar: 0.9, chat: 1.1, rightDock: 1.2 });
  assert.deepEqual(kept, { sidebar: 0.9, chat: 1.1, rightDock: 1.2, settings: 1 });

  const custom = settings.normalizeCustomSettings({ fontScale: { chat: 1.2 } }, []);
  assert.deepEqual(custom.fontScale, { sidebar: 1, chat: 1.2, rightDock: 1, settings: 1 });
});

test("chat transcript width defaults, clamps, and updates locally", () => {
  const width = (value) => ({
    width: value,
    expandProcessByDefault: false,
    showDetailedProgress: false,
    htmlPreviews: true,
  });
  assert.deepEqual(settings.normalizeChatTranscriptSettings(undefined), width(768));
  assert.deepEqual(settings.normalizeChatTranscriptSettings({ width: 400 }), width(560));
  assert.deepEqual(settings.normalizeChatTranscriptSettings({ width: 1400 }), width(1200));
  assert.deepEqual(settings.normalizeChatTranscriptSettings({ width: 920.4 }), width(920));

  const current = settings.normalizeSettings({ customSettings: { chatTranscript: { width: 768 } } });
  const updated = settings.updateChatTranscriptWidth(current, 960);
  assert.equal(updated.customSettings.chatTranscript.width, 960);
  assert.equal(settings.updateChatTranscriptWidth(updated, 960), updated);
});

test("detailed progress is opt-in, local, and independent of the other transcript settings", () => {
  assert.equal(settings.normalizeChatTranscriptSettings({}).showDetailedProgress, false);
  assert.equal(
    settings.normalizeChatTranscriptSettings({ showDetailedProgress: "yes" }).showDetailedProgress,
    false,
  );
  assert.equal(
    settings.normalizeChatTranscriptSettings({ showDetailedProgress: true }).showDetailedProgress,
    true,
  );

  const current = settings.normalizeSettings({});
  assert.equal(current.customSettings.chatTranscript.showDetailedProgress, false);
  const enabled = settings.updateShowDetailedProgress(current, true);
  assert.equal(enabled.customSettings.chatTranscript.showDetailedProgress, true);
  assert.equal(enabled.customSettings.chatTranscript.expandProcessByDefault, false);
  assert.equal(settings.updateShowDetailedProgress(enabled, true), enabled);

  const resized = settings.updateChatTranscriptWidth(
    settings.updateExpandProcessByDefault(enabled, true),
    960,
  );
  assert.equal(resized.customSettings.chatTranscript.showDetailedProgress, true);
  assert.equal(
    settings.normalizeSettings(JSON.parse(JSON.stringify(resized))).customSettings.chatTranscript
      .showDetailedProgress,
    true,
  );
});

test("expand-process-by-default is opt-in, local, and survives width updates (#1154)", () => {
  assert.equal(settings.normalizeChatTranscriptSettings({}).expandProcessByDefault, false);
  assert.equal(
    settings.normalizeChatTranscriptSettings({ expandProcessByDefault: "yes" })
      .expandProcessByDefault,
    false,
  );
  assert.equal(
    settings.normalizeChatTranscriptSettings({ expandProcessByDefault: true })
      .expandProcessByDefault,
    true,
  );

  const current = settings.normalizeSettings({});
  assert.equal(current.customSettings.chatTranscript.expandProcessByDefault, false);
  const enabled = settings.updateExpandProcessByDefault(current, true);
  assert.equal(enabled.customSettings.chatTranscript.expandProcessByDefault, true);
  assert.equal(enabled.customSettings.chatTranscript.width, 768);
  assert.equal(settings.updateExpandProcessByDefault(enabled, true), enabled);

  // Resizing the transcript must not drop the preference.
  const resized = settings.updateChatTranscriptWidth(enabled, 960);
  assert.equal(resized.customSettings.chatTranscript.expandProcessByDefault, true);
  assert.equal(
    settings.normalizeSettings(JSON.parse(JSON.stringify(resized))).customSettings.chatTranscript
      .expandProcessByDefault,
    true,
  );
});

test("close window behavior defaults to minimize and only accepts exit", () => {
  assert.equal(settings.normalizeCloseWindowBehavior(undefined), "minimize");
  assert.equal(settings.normalizeCloseWindowBehavior("tray"), "minimize");
  assert.equal(settings.normalizeCloseWindowBehavior("exit"), "exit");
  assert.equal(settings.getDefaultSettings().closeWindowBehavior, "minimize");
  assert.equal(
    settings.normalizeSettings({ closeWindowBehavior: "exit" }).closeWindowBehavior,
    "exit",
  );
  assert.equal(
    settings.normalizeSettings({ closeWindowBehavior: "nope" }).closeWindowBehavior,
    "minimize",
  );
});

test("system proxy config normalizes defaults, ports, and password flags", () => {
  const defaults = settings.getDefaultSettings().system.systemProxy;
  assert.deepEqual(defaults, {
    enabled: false,
    type: "http",
    host: "",
    port: 0,
    username: "",
    password: "",
  });

  const missing = settings.normalizeSystemSettings({}).systemProxy;
  assert.equal(missing.enabled, false);
  assert.equal(missing.type, "http");
  assert.equal(missing.port, 0);
  assert.equal(missing.passwordConfigured, false);

  const normalized = settings.normalizeSystemProxyConfig({
    enabled: true,
    type: "socks5",
    host: " 10.0.0.1 ",
    port: 1080,
    username: " user ",
    password: "secret",
  });
  assert.deepEqual(normalized, {
    enabled: true,
    type: "socks5",
    host: "10.0.0.1",
    port: 1080,
    username: "user",
    password: "secret",
    passwordConfigured: true,
  });

  assert.equal(settings.normalizeSystemProxyConfig({ port: 0 }).port, 0);
  assert.equal(settings.normalizeSystemProxyConfig({ port: 65536 }).port, 0);
  assert.equal(settings.normalizeSystemProxyConfig({ port: "abc" }).port, 0);
  assert.equal(settings.normalizeSystemProxyConfig({ port: "8080" }).port, 8080);
  assert.equal(settings.normalizeSystemProxyConfig({ type: "https" }).type, "http");
  assert.equal(
    settings.normalizeSystemProxyConfig({ password: "", passwordConfigured: true })
      .passwordConfigured,
    true,
  );
  assert.equal(settings.isValidSystemProxyHost("proxy.local"), true);
  assert.equal(settings.isValidSystemProxyHost("127.0.0.1"), true);
  assert.equal(settings.isValidSystemProxyHost("::1"), true);
  assert.equal(settings.isValidSystemProxyHost("[::1]"), true);
  assert.equal(settings.isValidSystemProxyHost("bad host/@"), false);
  assert.equal(settings.isValidSystemProxyHost("proxy.local:7890"), false);
});

test("custom provider useSystemProxy defaults to false and keeps explicit true", () => {
  assert.equal(settings.normalizeCustomProvider({ id: "p-1" }).useSystemProxy, false);
  assert.equal(
    settings.normalizeCustomProvider({ id: "p-1", useSystemProxy: "yes" }).useSystemProxy,
    false,
  );
  assert.equal(
    settings.normalizeCustomProvider({ id: "p-1", useSystemProxy: true }).useSystemProxy,
    true,
  );
  for (const provider of settings.getBuiltinCustomProviders()) {
    assert.equal(provider.useSystemProxy, false);
  }
});

test("system proxy password is redacted for web storage and gateway sync", () => {
  const base = settings.normalizeSettings({
    system: {
      systemProxy: {
        enabled: true,
        type: "socks5",
        host: "10.0.0.1",
        port: 1080,
        username: "user",
        password: "secret",
      },
    },
  });

  const webStored = sync.redactSettingsForWebStorage(base);
  assert.equal(webStored.system.systemProxy.password, "");
  assert.equal(webStored.system.systemProxy.passwordConfigured, true);

  const payload = sync.buildGatewaySettingsSyncPayload(base);
  assert.equal(payload.system.systemProxy.password, "");
  assert.equal(payload.system.systemProxy.passwordConfigured, true);
  assert.equal(payload.systemProxyPasswordUpdate, undefined);

  const webuiPayload = sync.buildGatewaySettingsSyncPayload(base, {
    includeProviderApiKeyUpdates: true,
  });
  assert.equal(webuiPayload.system.systemProxy.password, "");
  assert.equal(webuiPayload.systemProxyPasswordUpdate, "secret");
});

test("gateway sync merge keeps system proxy password against redacted payloads", () => {
  const current = settings.normalizeSettings({
    system: {
      systemProxy: {
        enabled: true,
        type: "http",
        host: "proxy.local",
        port: 7890,
        username: "user",
        password: "secret",
      },
    },
  });

  // 脱敏 system（password 空 + passwordConfigured=true）不得冲掉本地密码。
  const redactedIncoming = sync.buildGatewaySettingsSyncPayload(current);
  const merged = sync.applyGatewaySettingsSyncPayload(current, redactedIncoming);
  assert.equal(merged.system.systemProxy.password, "secret");
  assert.equal(merged.system.systemProxy.passwordConfigured, true);

  // sidecar 回填新密码。
  const withUpdate = sync.applyGatewaySettingsSyncPayload(current, {
    ...redactedIncoming,
    systemProxyPasswordUpdate: "next-secret",
  });
  assert.equal(withUpdate.system.systemProxy.password, "next-secret");
  assert.equal(withUpdate.system.systemProxy.passwordConfigured, true);

  // passwordConfigured === false 是显式清除信号。
  const clearedIncoming = sync.buildGatewaySettingsSyncPayload(current);
  clearedIncoming.system = {
    ...clearedIncoming.system,
    systemProxy: {
      ...clearedIncoming.system.systemProxy,
      password: "",
      passwordConfigured: false,
    },
  };
  const cleared = sync.applyGatewaySettingsSyncPayload(current, clearedIncoming);
  assert.equal(cleared.system.systemProxy.password, "");
  assert.equal(cleared.system.systemProxy.passwordConfigured, false);

  // 其余 systemProxy 字段随 incoming 收敛（host/port 变化生效）。
  const hostChanged = sync.buildGatewaySettingsSyncPayload(current);
  hostChanged.system = {
    ...hostChanged.system,
    systemProxy: { ...hostChanged.system.systemProxy, host: "proxy2.local", port: 1080 },
  };
  const mergedHost = sync.applyGatewaySettingsSyncPayload(current, hostChanged);
  assert.equal(mergedHost.system.systemProxy.host, "proxy2.local");
  assert.equal(mergedHost.system.systemProxy.port, 1080);
  assert.equal(mergedHost.system.systemProxy.password, "secret");
});

test("xai provider model defaults come from the generated model catalog", () => {
  assert.equal(settings.getProviderModelDefaults("xai", "grok-4.5").contextWindow, 500_000);
  // 上游（models.dev）已下架的旧模型与目录未收录的模型一样吃供应商兜底值。
  assert.equal(settings.getProviderModelDefaults("xai", "grok-3").contextWindow, 400_000);
  assert.equal(settings.getProviderModelDefaults("xai", "grok-unknown").contextWindow, 400_000);
});

test("gateway sync keeps all desktop font families local", () => {
  const current = settings.normalizeSettings({
    customSettings: {
      interfaceFontFamily: "Inter",
      chatFontFamily: "Charter",
      codeFontFamily: "Menlo",
    },
  });
  const incoming = sync.buildGatewaySettingsSyncPayload(
    settings.normalizeSettings({
      customSettings: {
        interfaceFontFamily: "Arial",
        chatFontFamily: "Georgia",
        codeFontFamily: "Monaco",
      },
    }),
  );

  assert.equal(incoming.customSettings.interfaceFontFamily, "");
  assert.equal(incoming.customSettings.chatFontFamily, "");
  assert.equal(incoming.customSettings.codeFontFamily, "");
  const merged = sync.applyGatewaySettingsSyncPayload(current, incoming).customSettings;
  assert.equal(merged.interfaceFontFamily, "Inter");
  assert.equal(merged.chatFontFamily, "Charter");
  assert.equal(merged.codeFontFamily, "Menlo");
});

test("gateway sync carries the composer context display mode across surfaces", () => {
  // 与字体/宽度等设备本地偏好不同：展示样式是全局产品偏好，不进
  // syncableCustomSettings 的重置清单，桌面端与 WebUI 同步生效。
  const current = settings.normalizeSettings({});
  for (const mode of ["ring", "both"]) {
    const incoming = sync.buildGatewaySettingsSyncPayload(
      settings.normalizeSettings({ customSettings: { composerContextDisplay: mode } }),
    );
    assert.equal(incoming.customSettings.composerContextDisplay, mode);
    assert.equal(
      sync.applyGatewaySettingsSyncPayload(current, incoming).customSettings
        .composerContextDisplay,
      mode,
    );
  }
});

test("degenerate catalog limits (output == context window) are clamped in the snapshot", () => {
  // 社区目录对不公布输出上限的供应商记"输出=窗口"（grok-4.5 上游 500K/500K），
  // 照单全收会把压缩阈值挤到下限。生成期统一钳到 min(32K, 窗口/4)。
  const grok45 = settings.getProviderModelDefaults("xai", "grok-4.5");
  assert.equal(grok45.contextWindow, 500_000);
  assert.equal(grok45.maxOutputToken, 32_000);
  const grok46 = settings.getProviderModelDefaults("xai", "grok-4.6");
  assert.equal(grok46.contextWindow, 500_000);
  assert.equal(grok46.maxOutputToken, 32_000);
  // 非退化条目原样透传（grok-4.3 = 1M/30K）。
  const grok43 = settings.getProviderModelDefaults("xai", "grok-4.3");
  assert.equal(grok43.contextWindow, 1_000_000);
  assert.equal(grok43.maxOutputToken, 30_000);
});

test("cross-provider models resolve real catalog limits instead of provider fallback", () => {
  // 中转聚合把别家模型挂在本供应商类型下：grok-4.5 配在 anthropic 下也要
  // 显示真实限额（500K/32K），而不是 claude_code 兜底 200K/32K。
  const grokUnderAnthropic = settings.getProviderModelDefaults("claude_code", "grok-4.5");
  assert.equal(grokUnderAnthropic.contextWindow, 500_000);
  assert.equal(grokUnderAnthropic.maxOutputToken, 32_000);
  // 反向同理：claude 模型挂在 OpenAI 兼容供应商下读 anthropic 目录。
  const claudeUnderCodex = settings.getProviderModelDefaults("codex", "claude-opus-4-5");
  assert.equal(claudeUnderCodex.contextWindow, 200_000);
  assert.equal(claudeUnderCodex.maxOutputToken, 64_000);
  const geminiUnderXai = settings.getProviderModelDefaults("xai", "gemini-2.5-pro");
  assert.equal(geminiUnderXai.contextWindow, 1_048_576);
  assert.equal(geminiUnderXai.maxOutputToken, 65_536);
  // 装饰 id 的候选链对跨供应商回查同样生效。
  assert.equal(
    settings.getProviderModelDefaults("claude_code", "GROK-4.5@prod").contextWindow,
    500_000,
  );
  // 国内厂商模型（deepseek/glm/qwen/kimi/MiniMax 等分区）配在任一类型下，
  // 都经跨供应商回查取真实限额。
  const deepseekUnderClaude = settings.getProviderModelDefaults(
    "claude_code",
    "deepseek-v4-flash",
  );
  assert.deepEqual(
    pickLimits(deepseekUnderClaude),
    catalogLimits("deepseek", "deepseek-v4-flash"),
  );
  assert.notDeepEqual(
    pickLimits(deepseekUnderClaude),
    modelCatalog.PROVIDER_FALLBACK_LIMITS.claude_code,
  );
  const glmUnderCodex = settings.getProviderModelDefaults("codex", "glm-4.7");
  assert.deepEqual(pickLimits(glmUnderCodex), catalogLimits("zhipuai", "glm-4.7"));
  assert.notDeepEqual(pickLimits(glmUnderCodex), modelCatalog.PROVIDER_FALLBACK_LIMITS.codex);
  // 混合大小写目录 id（MiniMax-M2.1）：小写配置经索引小写别名命中。
  assert.equal(settings.getProviderModelDefaults("codex", "minimax-m2.1").contextWindow, 204_800);
  // 全目录未收录的模型仍吃本供应商兜底值。
  assert.equal(
    settings.getProviderModelDefaults("claude_code", "some-custom-model").contextWindow,
    200_000,
  );
  // Anthropic 形态的未知 id（[1m]/adaptive 启发式）优先级高于跨供应商回查：
  // [1m] 是用户对部署窗口的显式声明。
  assert.equal(
    settings.getProviderModelDefaults("claude_code", "grok-4.5[1m]").contextWindow,
    1_000_000,
  );
});

test("stale fallback limits persisted for cross-provider models are repaired on read", () => {
  // 跨供应商回查上线前，grok-4.5 挂 anthropic 下会以 200K/32K 兜底对落库：
  // 读侧识别并替换为目录真实限额，不需要用户删除重加。存量无 limitsSource
  // 字段，推断规则判其为 fallback（落库值恰等于当时的兜底对），随即按
  // catalog/fallback 重解析规则刷新为当前目录真值，来源改记 catalog。
  const repaired = settings.normalizeProviderModelConfig(
    { id: "grok-4.5", contextWindow: 200_000, maxOutputToken: 32_000 },
    "claude_code",
  );
  assert.equal(repaired.contextWindow, 500_000);
  assert.equal(repaired.maxOutputToken, 32_000);
  assert.equal(repaired.limitsSource, "catalog");
  // 任一值偏离兜底对 = 用户显式配置，推断为 user，原样保留、不重解析。
  const custom = settings.normalizeProviderModelConfig(
    { id: "grok-4.5", contextWindow: 200_000, maxOutputToken: 30_000 },
    "claude_code",
  );
  assert.equal(custom.contextWindow, 200_000);
  assert.equal(custom.maxOutputToken, 30_000);
  assert.equal(custom.limitsSource, "user");
  // 目录外的本供应商 id（claude-opus-4-1 不在当前目录快照里）不受存量修复
  // 误伤：落库值恰好等于兜底对，推断链判定为 fallback，数值不变、来源如实
  // 记为 fallback（并非目录真值，只是巧合相等）。
  const native = settings.normalizeProviderModelConfig(
    { id: "claude-opus-4-1", contextWindow: 200_000, maxOutputToken: 32_000 },
    "claude_code",
  );
  assert.equal(native.contextWindow, 200_000);
  assert.equal(native.maxOutputToken, 32_000);
  assert.equal(native.limitsSource, "fallback");
  // 新增（无存量限额）直接拿跨供应商默认值，来源记 catalog。
  const fresh = settings.normalizeProviderModelConfig("grok-4.5", "claude_code");
  assert.equal(fresh.contextWindow, 500_000);
  assert.equal(fresh.maxOutputToken, 32_000);
  assert.equal(fresh.limitsSource, "catalog");
});

test("legacy configs without limitsSource infer catalog/fallback/user by matching stored value", () => {
  // 推断规则 1：落库值等于当前目录解析结果 → catalog。
  const catalogMatch = settings.normalizeProviderModelConfig(
    { id: "grok-4.5", contextWindow: 500_000, maxOutputToken: 32_000 },
    "xai",
  );
  assert.equal(catalogMatch.limitsSource, "catalog");
  // 推断规则 2：落库值等于当前供应商兜底常量、且目录/跨供应商都查不到 → fallback。
  const fallbackMatch = settings.normalizeProviderModelConfig(
    { id: "relay-only-model", contextWindow: 400_000, maxOutputToken: 142_000 },
    "xai",
  );
  assert.equal(fallbackMatch.limitsSource, "fallback");
  // 推断规则 3：两者都不等 → user（无法证明不是用户手改，保守保留原值）。
  const userMatch = settings.normalizeProviderModelConfig(
    { id: "relay-only-model", contextWindow: 300_000, maxOutputToken: 50_000 },
    "xai",
  );
  assert.equal(userMatch.contextWindow, 300_000);
  assert.equal(userMatch.maxOutputToken, 50_000);
  assert.equal(userMatch.limitsSource, "user");
});

test("provider-sourced limits are not reparsed on load; user-sourced limits are never touched", () => {
  // provider 来源：供应商上次刷新自带的真实限额，加载阶段没有新的接口响应
  // 可用，原样保留落库值，即使它和当前目录/兜底值都不一致。
  const providerSourced = settings.normalizeProviderModelConfig(
    { id: "grok-4.5", contextWindow: 999_000, maxOutputToken: 40_000, limitsSource: "provider" },
    "xai",
  );
  assert.equal(providerSourced.contextWindow, 999_000);
  assert.equal(providerSourced.maxOutputToken, 40_000);
  assert.equal(providerSourced.limitsSource, "provider");
  // user 来源：即使数值恰好等于当前目录真值，也保持 user 标记，不被目录更新
  // 悄悄"升级"回 catalog（避免用户下次手动改动时被目录波动覆盖的假象）。
  const userSourced = settings.normalizeProviderModelConfig(
    { id: "grok-4.5", contextWindow: 500_000, maxOutputToken: 32_000, limitsSource: "user" },
    "xai",
  );
  assert.equal(userSourced.contextWindow, 500_000);
  assert.equal(userSourced.maxOutputToken, 32_000);
  assert.equal(userSourced.limitsSource, "user");
});

test("provider-declared limits from a fresh /v1/models response are always tagged provider", () => {
  // extractProviderDeclaredLimits 命中（如 OpenRouter 的 context_length）时
  // 无条件记 provider，即使旧存档已有 limitsSource 也会被本次响应覆盖——
  // 这是唯一比落库值更新鲜的数据源。
  const declared = settings.normalizeProviderModelConfig(
    {
      id: "some-openrouter-model",
      context_length: 300_000,
      top_provider: { max_completion_tokens: 50_000 },
      contextWindow: 200_000,
      maxOutputToken: 32_000,
      limitsSource: "user",
    },
    "codex",
  );
  assert.equal(declared.contextWindow, 300_000);
  assert.equal(declared.maxOutputToken, 50_000);
  assert.equal(declared.limitsSource, "provider");
});

test("K-brain model discovery limits accept camelCase response fields", () => {
  const declared = settings.normalizeProviderModelConfig(
    {
      id: "kbrain-model",
      contextWindow: 200_000,
      maxOutputTokens: 64_000,
      maxOutputToken: 32_000,
    },
    "codex",
  );
  assert.equal(declared.contextWindow, 200_000);
  assert.equal(declared.maxOutputToken, 64_000);
  assert.equal(declared.limitsSource, "provider");
});

test("persisted degenerate limits are repaired at normalize time for every provider", () => {
  // 坏目录数据落库期间加入的模型：读侧修复，不需要用户重新添加。
  const repaired = settings.normalizeProviderModelConfig(
    { id: "grok-4.5", contextWindow: 500_000, maxOutputToken: 500_000 },
    "xai",
  );
  assert.equal(repaired.contextWindow, 500_000);
  assert.equal(repaired.maxOutputToken, 32_000);
  // 用户显式配置的合法输出上限保持不动。
  const custom = settings.normalizeProviderModelConfig(
    { id: "grok-4.5", contextWindow: 500_000, maxOutputToken: 64_000 },
    "xai",
  );
  assert.equal(custom.maxOutputToken, 64_000);
  // 小窗口退化条目按窗口 1/4 保底留输入预算。
  const tiny = settings.normalizeProviderModelConfig(
    { id: "relay-grok", contextWindow: 8_192, maxOutputToken: 8_192 },
    "xai",
  );
  assert.equal(tiny.contextWindow, 8_192);
  assert.equal(tiny.maxOutputToken, 2_048);
  // 修复规则对所有供应商统一生效（不是 xai 特例）。
  const codex = settings.normalizeProviderModelConfig(
    { id: "custom-model", contextWindow: 128_000, maxOutputToken: 128_000 },
    "codex",
  );
  assert.equal(codex.maxOutputToken, 32_000);
});

test("usage query defaults disabled and redacts query credentials", () => {
  const provider = settings.normalizeCustomProvider({
    usageQuery: {
      mode: "newapi",
      accessToken: "access-token",
      secretAccessKey: "secret-access-key",
    },
  });

  assert.equal(provider.usageQuery.enabled, false);
  assert.equal(provider.usageQuery.mode, "newapi");
  assert.equal(provider.usageQuery.timeoutSecs, 10);

  // balance(官方余额适配器)是合法模式;未知值统一回退自定义脚本。
  const balance = settings.normalizeCustomProvider({ usageQuery: { mode: "balance" } });
  assert.equal(balance.usageQuery.mode, "balance");
  const unknown = settings.normalizeCustomProvider({ usageQuery: { mode: "mystery" } });
  assert.equal(unknown.usageQuery.mode, "newapi");
  // 默认查询方式是 NewAPI 模板;显式保存过的 custom 保持不变。
  assert.equal(settings.getDefaultUsageQueryConfig().mode, "newapi");
  const explicitCustom = settings.normalizeCustomProvider({ usageQuery: { mode: "custom" } });
  assert.equal(explicitCustom.usageQuery.mode, "custom");

  // 每模式独立脚本:逐项 trim、空槽位与未知键丢弃。
  const withScripts = settings.normalizeCustomProvider({
    usageQuery: { scripts: { custom: "  (a)  ", general: "   ", bogus: "(x)" } },
  });
  assert.deepEqual(withScripts.usageQuery.scripts, { custom: "(a)" });

  // 超时 clamp:2-30 秒。
  const clamped = settings.normalizeCustomProvider({ usageQuery: { timeoutSecs: 500 } });
  assert.equal(clamped.usageQuery.timeoutSecs, 30);

  const withApiKey = settings.normalizeCustomProvider({
    usageQuery: { mode: "general", apiKey: "usage-key" },
  });
  const redacted = sync.redactCustomProvidersForGateway([provider, withApiKey]);
  assert.equal(redacted[0].usageQuery.accessToken, "");
  assert.equal(redacted[0].usageQuery.secretAccessKey, "");
  assert.equal(redacted[0].usageQuery.accessTokenConfigured, true);
  assert.equal(redacted[0].usageQuery.secretAccessKeyConfigured, true);
  assert.equal(redacted[1].usageQuery.apiKey, "");
  assert.equal(redacted[1].usageQuery.apiKeyConfigured, true);
});

test("usage query secret updates are emitted and applied without exposing the values", () => {
  const previous = settings.normalizeSettings({
    customProviders: [{ id: "provider-1", usageQuery: { accessToken: "old-token" } }],
  });
  const next = settings.normalizeSettings({
    customProviders: [
      {
        id: "provider-1",
        usageQuery: { apiKey: "new-key", accessToken: "new-token", secretAccessKey: "new-secret" },
      },
    ],
  });

  const update = sync.buildGatewaySettingsSyncUpdatePayload(previous, next, {
    includeProviderApiKeyUpdates: true,
  });
  assert.deepEqual(update.providerUsageQuerySecretUpdates, {
    "provider-1": { apiKey: "new-key", accessToken: "new-token", secretAccessKey: "new-secret" },
  });
  assert.equal(update.customProviders[0].usageQuery.apiKey, "");
  assert.equal(update.customProviders[0].usageQuery.accessToken, "");
  assert.equal(update.customProviders[0].usageQuery.secretAccessKey, "");

  const applied = sync.applyGatewaySettingsSyncPayload(previous, {
    customProviders: update.customProviders,
    providerUsageQuerySecretUpdates: update.providerUsageQuerySecretUpdates,
  });
  assert.equal(applied.customProviders[0].usageQuery.apiKey, "new-key");
  assert.equal(applied.customProviders[0].usageQuery.accessToken, "new-token");
  assert.equal(applied.customProviders[0].usageQuery.secretAccessKey, "new-secret");
});

test("clearing a configured usage query secret emits an explicit empty update", () => {
  // WebUI 侧秘密恒被脱敏为空串,值比较发现不了"删除已配置密钥"——
  // Configured true→false 是显式清除信号,必须产出空串 sidecar 条目。
  const previous = settings.normalizeSettings({
    customProviders: [
      { id: "provider-1", usageQuery: { apiKey: "", apiKeyConfigured: true } },
    ],
  });
  const next = settings.normalizeSettings({
    customProviders: [
      { id: "provider-1", usageQuery: { apiKey: "", apiKeyConfigured: false } },
    ],
  });

  const update = sync.buildGatewaySettingsSyncUpdatePayload(previous, next, {
    includeProviderApiKeyUpdates: true,
  });
  assert.deepEqual(update.providerUsageQuerySecretUpdates, {
    "provider-1": { apiKey: "" },
  });

  const applied = sync.applyGatewaySettingsSyncPayload(previous, {
    customProviders: update.customProviders,
    providerUsageQuerySecretUpdates: update.providerUsageQuerySecretUpdates,
  });
  assert.equal(applied.customProviders[0].usageQuery.apiKey, "");
  assert.equal(applied.customProviders[0].usageQuery.apiKeyConfigured, false);
});

const FAILOVER_SYNC_PROVIDERS = [
  {
    id: "provider-primary",
    name: "Primary",
    type: "claude_code",
    baseUrl: "https://primary.example.com",
    apiKey: "key-primary",
    models: [{ id: "claude-fable-5", contextWindow: 200000, maxOutputToken: 8192 }],
    activeModels: ["claude-fable-5"],
  },
  {
    id: "provider-backup",
    name: "Backup",
    type: "claude_code",
    baseUrl: "https://backup.example.com",
    apiKey: "key-backup",
    models: [{ id: "claude-fable-5", contextWindow: 200000, maxOutputToken: 8192 }],
    activeModels: ["claude-fable-5"],
  },
];

test("model failover changes appear in the gateway settings update payload", () => {
  const previous = settings.normalizeSettings({ customProviders: FAILOVER_SYNC_PROVIDERS });
  const next = settings.updateModelFailover(previous, "claude_code", {
    enabled: true,
    queue: ["provider-backup"],
  });

  const update = sync.buildGatewaySettingsSyncUpdatePayload(previous, next);
  assert.deepEqual(update.modelFailover?.claude_code.queue, ["provider-backup"]);
  assert.equal(update.modelFailover?.claude_code.enabled, true);

  // Untouched settings must not produce a modelFailover entry.
  const noChange = sync.buildGatewaySettingsSyncUpdatePayload(next, next);
  assert.equal(Object.hasOwn(noChange, "modelFailover"), false);
});

test("model failover round-trips through gateway settings sync", () => {
  const source = settings.updateModelFailover(
    settings.normalizeSettings({ customProviders: FAILOVER_SYNC_PROVIDERS }),
    "claude_code",
    {
      enabled: true,
      queue: ["provider-backup"],
      maxSwitches: 2,
      failureThreshold: 5,
      cooldownSeconds: 120,
    },
  );

  const payload = sync.buildGatewaySettingsSyncPayload(source);
  const received = sync.applyGatewaySettingsSyncPayload(
    settings.normalizeSettings({ customProviders: FAILOVER_SYNC_PROVIDERS }),
    payload,
  );

  assert.deepEqual(received.modelFailover, source.modelFailover);

  // A payload without the field keeps the receiver's current config.
  const partial = sync.applyGatewaySettingsSyncPayload(received, { theme: "dark" });
  assert.deepEqual(partial.modelFailover, received.modelFailover);
});

test("workspace resources inherit Skill Hub and MCP Hub defaults when no settings exist", () => {
  const appSettings = settings.normalizeSettings({
    system: { workdir: "/repo" },
    skills: { enabled: true, selected: ["review", "docs"] },
    mcp: {
      servers: [
        { id: "github", enabled: true },
        { id: "disabled", enabled: false },
      ],
    },
  });

  const effective = settings.resolveWorkspaceResources(appSettings, "/repo");
  assert.equal(effective.mode, "inherit");
  assert.equal(effective.skillsEnabled, true);
  assert.ok(effective.skillNames.includes("review"));
  assert.ok(effective.skillNames.includes("docs"));
  assert.deepEqual(effective.mcpServers.map((server) => server.id), ["github"]);
});

test("workspace custom and off settings apply to Skills and MCP together", () => {
  const base = settings.normalizeSettings({
    skills: { enabled: true, selected: ["global-skill"] },
    mcp: {
      servers: [
        { id: "github", enabled: true },
        { id: "filesystem", enabled: true },
        { id: "disabled", enabled: false },
      ],
    },
    system: {
      workspaceResourceSettings: {
        "/repo/custom/": {
          mode: "custom",
          skillNames: ["workspace-skill", "workspace-skill", ""],
          mcpServerIds: ["filesystem", "disabled", "missing"],
          stateVersion: 2,
          writerId: "client-a",
          updatedAt: 10,
        },
        "/repo/off": {
          mode: "off",
          skillNames: ["ignored"],
          mcpServerIds: ["github"],
          stateVersion: 1,
          writerId: "client-a",
          updatedAt: 11,
        },
      },
    },
  });

  const custom = settings.resolveWorkspaceResources(base, "/repo/custom");
  assert.equal(custom.mode, "custom");
  assert.ok(custom.skillNames.includes("workspace-skill"));
  assert.ok(!custom.skillNames.includes("global-skill"));
  assert.deepEqual(custom.mcpServers.map((server) => server.id), ["filesystem"]);

  const off = settings.resolveWorkspaceResources(base, "/repo/off");
  assert.deepEqual(off, {
    mode: "off",
    skillsEnabled: false,
    skillNames: [],
    mcpServerIds: [],
    mcpServers: [],
  });
});

test("workspace MCP views keep manager settings live while filtering custom exposure", () => {
  const appSettings = settings.normalizeSettings({
    mcp: {
      servers: [
        { id: "enabled", enabled: true },
        { id: "disabled", enabled: false },
        { id: "other", enabled: true },
      ],
    },
    system: {
      workspaceResourceSettings: {
        "/repo/custom": {
          mode: "custom",
          mcpServerIds: ["enabled", "disabled"],
          stateVersion: 1,
        },
      },
    },
  });
  const inherited = settings.resolveWorkspaceResources(appSettings, "/repo/inherit");
  assert.strictEqual(settings.filterMcpSettingsForWorkspace(appSettings.mcp, inherited), appSettings.mcp);
  assert.deepEqual(inherited.mcpServerIds, ["enabled", "disabled", "other"]);

  const custom = settings.resolveWorkspaceResources(appSettings, "/repo/custom");
  assert.deepEqual(custom.mcpServers.map((server) => server.id), ["enabled"]);
  assert.deepEqual(custom.mcpServerIds, ["enabled", "disabled"]);
  assert.deepEqual(
    settings.filterMcpSettingsForWorkspace(appSettings.mcp, custom).servers.map((server) => ({
      id: server.id,
      enabled: server.enabled,
    })),
    [
      { id: "enabled", enabled: true },
      { id: "disabled", enabled: false },
    ],
  );
});

test("workspace resource sync merges per path and keeps the deterministic newer writer", () => {
  const current = settings.normalizeSettings({
    system: {
      workspaceResourceSettings: {
        "/repo/a": {
          mode: "custom",
          skillNames: ["a-old"],
          mcpServerIds: [],
          stateVersion: 2,
          writerId: "client-a",
          updatedAt: 10,
        },
      },
    },
  });
  const incoming = settings.normalizeSettings({
    system: {
      workspaceResourceSettings: {
        "/repo/a": {
          mode: "inherit",
          stateVersion: 2,
          writerId: "client-z",
          updatedAt: Date.now(),
        },
        "/repo/b": {
          mode: "custom",
          skillNames: ["b"],
          mcpServerIds: ["mcp-b"],
          stateVersion: 1,
          writerId: "client-b",
          updatedAt: 12,
        },
      },
    },
  });

  const applied = sync.applyGatewaySettingsSyncPayload(current, { system: incoming.system });
  assert.equal(applied.system.workspaceResourceSettings["/repo/a"].mode, "inherit");
  assert.deepEqual(applied.system.workspaceResourceSettings["/repo/b"].skillNames, ["b"]);
});

test("resetting a removed workspace leaves an inherit tombstone for the same path", () => {
  const base = settings.normalizeSettings({
    skills: { enabled: true, selected: ["global-skill"] },
    mcp: { servers: [{ id: "global-mcp", enabled: true }] },
    system: {
      workspaceResourceSettings: {
        "/repo/removed": {
          mode: "custom",
          skillNames: ["workspace-skill"],
          mcpServerIds: ["workspace-mcp"],
          projectPrompt: "Removed project prompt",
          projectPromptStrategy: "replace",
          stateVersion: 4,
          writerId: "old-writer",
          updatedAt: 10,
        },
      },
    },
  });

  const reset = settings.resetWorkspaceResourceSettings(base, "/repo/removed/");
  const tombstone = reset.system.workspaceResourceSettings["/repo/removed"];
  assert.equal(tombstone.mode, "inherit");
  assert.equal(tombstone.stateVersion, 5);
  assert.deepEqual(tombstone.skillNames, []);
  assert.deepEqual(tombstone.mcpServerIds, []);
  assert.equal(tombstone.projectPrompt, "");
  assert.equal(tombstone.projectPromptStrategy, "append");
  const readded = settings.resolveWorkspaceResources(reset, "/repo/removed");
  assert.ok(readded.skillNames.includes("global-skill"));
  assert.deepEqual(readded.mcpServers.map((server) => server.id), ["global-mcp"]);
});

test("deleted Skill and MCP references cannot reactivate after same-name reinstall", () => {
  const base = settings.normalizeSettings({
    skills: { enabled: true, selected: [] },
    mcp: {
      servers: [
        { id: "deleted-mcp", enabled: true },
        { id: "kept-mcp", enabled: true },
      ],
    },
    system: {
      workspaceResourceSettings: {
        "/repo/custom": {
          mode: "custom",
          skillNames: ["deleted-skill", "kept-skill"],
          mcpServerIds: ["deleted-mcp", "kept-mcp"],
          stateVersion: 7,
          writerId: "old-writer",
          updatedAt: 10,
        },
      },
    },
  });

  const cleaned = settings.removeWorkspaceResourceReferences(base, {
    skillNames: ["deleted-skill"],
    mcpServerIds: ["deleted-mcp"],
  });
  const entry = cleaned.system.workspaceResourceSettings["/repo/custom"];
  assert.deepEqual(entry.skillNames, ["kept-skill"]);
  assert.deepEqual(entry.mcpServerIds, ["kept-mcp"]);
  assert.equal(entry.stateVersion, 8);
  const afterReinstall = settings.resolveWorkspaceResources(cleaned, "/repo/custom");
  assert.ok(!afterReinstall.skillNames.includes("deleted-skill"));
  assert.ok(afterReinstall.skillNames.includes("kept-skill"));
  assert.deepEqual(afterReinstall.mcpServers.map((server) => server.id), ["kept-mcp"]);
});

test("workspace resource normalization preserves active entries up to its bounded limit", () => {
  const workspaceResourceSettings = Object.fromEntries(
    Array.from({ length: 150 }, (_, index) => [
      `/repo/${index}`,
      {
        mode: "custom",
        skillNames: [`skill-${index}`],
        mcpServerIds: [],
        stateVersion: 1,
        writerId: "test",
        updatedAt: index + 1,
      },
    ]),
  );
  const normalized = settings.normalizeWorkspaceResourceSettings(workspaceResourceSettings);
  assert.equal(Object.keys(normalized).length, 150);
  assert.deepEqual(normalized["/repo/149"].skillNames, ["skill-149"]);
});

test("workspace resource normalization expires only old inherit tombstones", () => {
  const now = Date.now();
  const old = now - 91 * 24 * 60 * 60 * 1000;
  const normalized = settings.normalizeWorkspaceResourceSettings({
    "/repo/old-tombstone": {
      mode: "inherit",
      stateVersion: 2,
      writerId: "test",
      updatedAt: old,
    },
    "/repo/custom": {
      mode: "custom",
      skillNames: ["kept"],
      stateVersion: 2,
      writerId: "test",
      updatedAt: old,
    },
    "/repo/off": {
      mode: "off",
      stateVersion: 2,
      writerId: "test",
      updatedAt: old,
    },
    "/repo/recent-tombstone": {
      mode: "inherit",
      stateVersion: 2,
      writerId: "test",
      updatedAt: now,
    },
    "/repo/project-prompt": {
      mode: "inherit",
      projectPrompt: "Keep project context",
      projectPromptStrategy: "append",
      stateVersion: 2,
      writerId: "test",
      updatedAt: old,
    },
  });
  assert.equal(normalized["/repo/old-tombstone"], undefined);
  assert.equal(normalized["/repo/custom"].mode, "custom");
  assert.equal(normalized["/repo/off"].mode, "off");
  assert.equal(normalized["/repo/recent-tombstone"].mode, "inherit");
  assert.equal(normalized["/repo/project-prompt"].projectPrompt, "Keep project context");
});

test("workspace resource overflow prefers active entries and newest tombstones deterministically", () => {
  const now = Date.now();
  const workspaceResourceSettings = {};
  for (let index = 0; index < 250; index += 1) {
    workspaceResourceSettings[`/repo/tombstone-${String(index).padStart(3, "0")}`] = {
      mode: "inherit",
      stateVersion: 1,
      writerId: "test",
      updatedAt: now - index,
    };
  }
  for (let index = 0; index < 20; index += 1) {
    workspaceResourceSettings[`/repo/custom-${String(index).padStart(2, "0")}`] = {
      mode: index % 2 === 0 ? "custom" : "off",
      skillNames: [`skill-${index}`],
      stateVersion: 1,
      writerId: "test",
      updatedAt: now - 1_000_000 - index,
    };
  }
  const normalized = settings.normalizeWorkspaceResourceSettings(workspaceResourceSettings);
  assert.equal(Object.keys(normalized).length, 256);
  for (let index = 0; index < 20; index += 1) {
    assert.ok(normalized[`/repo/custom-${String(index).padStart(2, "0")}`]);
  }
  assert.ok(normalized["/repo/tombstone-235"]);
  assert.equal(normalized["/repo/tombstone-236"], undefined);
});

test("workspace resource overflow uses locale-independent Unicode code-point ordering", () => {
  const entries = {};
  for (let index = 0; index < 253; index += 1) {
    entries[`/repo/${String(index).padStart(3, "0")}`] = {
      mode: "off",
      stateVersion: 1,
      updatedAt: 1,
    };
  }
  for (const suffix of ["A", "_", "a", "ä"]) {
    entries[`/repo/${suffix}`] = { mode: "off", stateVersion: 1, updatedAt: 1 };
  }
  const normalized = settings.normalizeWorkspaceResourceSettings(entries);
  assert.equal(Object.keys(normalized).length, 256);
  assert.ok(normalized["/repo/A"]);
  assert.ok(normalized["/repo/_"]);
  assert.ok(normalized["/repo/a"]);
  assert.equal(normalized["/repo/ä"], undefined);
});


test("sidebar shortcut migration tolerates partial and malformed preferences", () => {
  for (const input of [null, [], "hidden", {}]) {
    assert.deepEqual(settings.normalizeCustomSettings({ sidebarShortcuts: input }, []).sidebarShortcuts,
      { roles: true, skills: true, mcp: true, cron: true, memory: true, planning: true, "image-studio": true });
  }
  assert.deepEqual(settings.normalizeCustomSettings({ sidebarShortcuts: {
    skills: false, mcp: "false", cron: null, memory: true,
  } }, []).sidebarShortcuts, { roles: true, skills: false, mcp: true, cron: true, memory: true, planning: true, "image-studio": true });
});

test("desktop snapshots synchronize sidebar shortcuts to WebUI", () => {
  const desktop = settings.normalizeSettings({ customSettings: {
    sidebarShortcuts: { skills: false, mcp: true, cron: false, memory: true },
  } });
  const web = settings.normalizeSettings({ customSettings: {
    sidebarShortcuts: { skills: true, mcp: false, cron: true, memory: false },
  } });
  const snapshot = sync.buildGatewaySettingsSyncPayload(desktop);
  assert.deepEqual(snapshot.customSettings.sidebarShortcuts, desktop.customSettings.sidebarShortcuts);
  const hydrated = sync.applyGatewaySettingsSyncPayload(web, snapshot);
  assert.deepEqual(hydrated.customSettings.sidebarShortcuts, desktop.customSettings.sidebarShortcuts);
  assert.equal(sync.buildGatewaySettingsSyncUpdatePayload(desktop, hydrated).customSettings, undefined);
});

for (const resource of ["roles", "skills", "mcp", "cron", "memory", "planning", "image-studio"]) {
  test(`WebUI ${resource} shortcut edits synchronize in both directions without changing resources`, () => {
    let desktop = settings.normalizeSettings({});
    let web = sync.applyGatewaySettingsSyncPayload(
      settings.normalizeSettings({}), sync.buildGatewaySettingsSyncPayload(desktop),
    );
    for (const enabled of [false, true]) {
      const edited = settings.updateCustomSettings(web, {
        sidebarShortcuts: { ...web.customSettings.sidebarShortcuts, [resource]: enabled },
      });
      const update = sync.buildGatewaySettingsSyncUpdatePayload(web, edited);
      assert.deepEqual(Object.keys(update), ["customSettings"]);
      assert.equal(update.customSettings.sidebarShortcuts[resource], enabled);
      const received = sync.applyGatewaySettingsSyncPayload(desktop, update);
      assert.deepEqual(received.customSettings.sidebarShortcuts, edited.customSettings.sidebarShortcuts);
      for (const key of ["skills", "mcp", "memory"]) {
        assert.deepEqual(received[key], desktop[key]);
      }
      desktop = received;
      web = sync.applyGatewaySettingsSyncPayload(edited, sync.buildGatewaySettingsSyncPayload(desktop));
      assert.deepEqual(sync.buildGatewaySettingsSyncUpdatePayload(edited, web), {});
    }
  });
}

test("legacy gateway messages without sidebar shortcuts preserve the current preference", () => {
  const current = settings.normalizeSettings({ customSettings: {
    sidebarShortcuts: { skills: false, mcp: false, cron: false, memory: false },
  } });
  for (const incoming of [{}, { customSettings: {} }, { customSettings: { promptClarifyEnabled: false } }]) {
    const applied = sync.applyGatewaySettingsSyncPayload(current, incoming);
    assert.deepEqual(applied.customSettings.sidebarShortcuts, current.customSettings.sidebarShortcuts);
  }
});
