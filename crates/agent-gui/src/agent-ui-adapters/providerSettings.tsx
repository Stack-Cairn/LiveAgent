import "@liveagent/ui/i18n/namespaces/settings";
import { invoke } from "@liveagent/app/shims/tauriCore";
import { CheckCircle2, Download, Key, Loader2, RefreshCw } from "@liveagent/ui/components/IconSet";
import { Button, RefreshButton } from "@liveagent/ui/components/ui/button";
import { CopyButton } from "@liveagent/ui/components/ui/copy-button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@liveagent/ui/components/ui/dialog";
import { useLocale } from "@liveagent/ui/i18n/index";
import type {
  ProviderProbeInput,
  ProviderProbeResult,
} from "@liveagent/ui/lib/diagnostics/probeResults";
import { supportsProviderProbe } from "@liveagent/ui/lib/kbrain/health";
import type { CustomHeader } from "@liveagent/ui/lib/providers/customHeaders";
import { parseProviderProbeResult } from "@liveagent/ui/lib/providers/providerProbe";
import { cn } from "@liveagent/ui/lib/shared/utils";
import type { ProviderModelDiscoveryInput } from "@liveagent/ui/pages/settings/providerSettingsAdapter";
import {
  createDraftModelConfig,
  mergeFetchedModels,
} from "@liveagent/ui/pages/settings/providerUtils";
import { useMemo, useState } from "react";
import ccswitchLogoUrl from "../../src-tauri/icons/custom/ccswitch.png";
import cherryStudioLogoUrl from "../../src-tauri/icons/custom/cherrystudio.png";
import { createKBrainClient } from "../lib/kbrain/client";
import type { ProviderModelConfig } from "../lib/settings";
import {
  type AppSettings,
  type CodexRequestFormat,
  type CustomProvider,
  getDefaultUsageQueryConfig,
  normalizeProviderModelConfigs,
  type ProviderId,
  updateCustomProviders,
} from "../lib/settings";
import {
  type CherryProviderImportItem,
  type CherryProvidersResponse,
  CherryStudioImportModal,
} from "../pages/settings/CherryStudioImportModal";
import type { SetSettingsFn } from "../pages/settings/types";

export async function discoverProviderModels(
  input: ProviderModelDiscoveryInput,
): Promise<ProviderModelConfig[]> {
  const response = await createKBrainClient().discoverProviderModels(input.providerId, input);
  const models = Array.isArray(response)
    ? response
    : response && typeof response === "object"
      ? (response as { models?: unknown }).models
      : undefined;
  if (!Array.isArray(models)) throw new Error("Malformed provider model discovery response");
  return normalizeProviderModelConfigs(models, input.type);
}

const PROVIDER_PROBE_HEALTH_TIMEOUT_MS = 5_000;

/**
 * Runs K-brain's connectivity probe on a provider draft. The body is the model
 * discovery draft plus the model for the chat step; failed steps come back
 * inside the result, only a refused or unreachable request throws. A backend
 * without the route rejects with `code: "provider_probe_unsupported"`.
 */
export async function probeProvider(input: ProviderProbeInput): Promise<ProviderProbeResult> {
  return parseProviderProbeResult(
    await createKBrainClient().probeProvider(input.providerId, input),
  );
}

/**
 * Whether the connected backend serves the probe (capability `provider_probe`).
 * Resolves only for an answer from the backend; a health read that fails or
 * times out rejects, so "not supported" is never guessed.
 */
export async function providerProbeAvailable(): Promise<boolean> {
  return supportsProviderProbe(
    await createKBrainClient().getHealth(AbortSignal.timeout(PROVIDER_PROBE_HEALTH_TIMEOUT_MS)),
  );
}

export const providerCredentialsRedacted = true;

/**
 * Reads the stored provider API key back from the local K-brain backend. Only called on an
 * explicit user action (the eye button); returns null when nothing is stored.
 */
export async function revealStoredProviderApiKey(providerId: string): Promise<string | null> {
  const secrets = await createKBrainClient().revealProviderSecrets(providerId);
  return secrets.apiKey?.trim() ? secrets.apiKey : null;
}

type CcsProviderImportItem = {
  sourceId: string;
  appType: string;
  providerType: ProviderId;
  name: string;
  baseUrl: string;
  isFullUrl: boolean;
  modelsUrl?: string;
  apiKey: string;
  requestFormat: CodexRequestFormat;
  models?: string[];
  customHeaders?: CustomHeader[];
};

type CcsProvidersResponse = {
  status: string;
  message: string;
  providers: CcsProviderImportItem[];
};

const CHERRY_DATA_PATH_STORAGE_KEY = "liveagent.cherryStudioDataPath";

function sourceLogo(source: "ccswitch" | "cherry", className?: string) {
  return (
    <img
      src={source === "ccswitch" ? ccswitchLogoUrl : cherryStudioLogoUrl}
      alt=""
      draggable={false}
      className={cn("shrink-0 select-none rounded-lg object-contain", className)}
    />
  );
}

function readCherryDataPath() {
  try {
    return localStorage.getItem(CHERRY_DATA_PATH_STORAGE_KEY);
  } catch {
    return null;
  }
}

function normalizedBaseUrl(value: string) {
  return value.trim().replace(/\/+$/, "").toLowerCase();
}

function ccsImportIdentity(provider: Pick<CustomProvider, "type" | "name" | "baseUrl">) {
  const name = provider.name
    .replace(/[（(]ccswitch[）)]/i, "")
    .trim()
    .toLowerCase();
  return `${provider.type}\n${name}\n${normalizedBaseUrl(provider.baseUrl)}`;
}

function ccsItemKey(item: CcsProviderImportItem) {
  return `${item.appType}:${item.sourceId}`;
}

function ccsProviderIsTransferable(item: CcsProviderImportItem) {
  return (
    (item.baseUrl.trim().length > 0 && item.apiKey.trim().length > 0) ||
    (item.models?.length ?? 0) > 0
  );
}

export function providerFromCcs(
  item: CcsProviderImportItem,
  existingIds: Set<string>,
): CustomProvider {
  const baseId =
    `ccswitch-${item.sourceId}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "ccswitch-provider";
  let id = baseId;
  for (let index = 2; existingIds.has(id); index += 1) id = `${baseId}-${index}`;
  existingIds.add(id);
  const models = (item.models ?? []).map((model) =>
    createDraftModelConfig(item.providerType, model),
  );
  return {
    id,
    name: `${item.name.replace(/[（(]ccswitch[）)]/i, "").trim()}（ccswitch）`,
    type: item.providerType,
    baseUrl: item.baseUrl,
    isFullUrl: item.isFullUrl,
    ...(item.providerType !== "gemini" && item.modelsUrl?.trim()
      ? { modelsUrl: item.modelsUrl.trim() }
      : {}),
    apiKey: item.apiKey,
    apiKeyConfigured: item.apiKey.trim().length > 0,
    models,
    activeModels: models.map((model) => model.id),
    customHeaders: item.customHeaders?.map((header) => ({ ...header })) ?? [],
    requestFormat:
      item.providerType === "xai"
        ? "openai-responses"
        : item.providerType === "codex"
          ? item.requestFormat
          : undefined,
    reasoning: "off",
    promptCachingEnabled:
      item.providerType !== "gemini" &&
      item.providerType !== "xai" &&
      item.providerType !== "deepseek",
    nativeWebSearchEnabled: true,
    useSystemProxy: false,
    usageQuery: getDefaultUsageQueryConfig(),
  };
}

function cherryProviderId(item: CherryProviderImportItem) {
  return (
    `cherry-studio-${item.sourceId}`
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "cherry-studio-provider"
  );
}

function cherryProviderName(item: CherryProviderImportItem, allItems: CherryProviderImportItem[]) {
  const duplicateCount = allItems.filter(
    (candidate) =>
      candidate.name.trim().toLowerCase() === item.name.trim().toLowerCase() &&
      candidate.providerType === item.providerType &&
      normalizedBaseUrl(candidate.baseUrl) === normalizedBaseUrl(item.baseUrl),
  ).length;
  if (duplicateCount <= 1) return `${item.name.trim()}（Cherry Studio）`;
  return `${item.name.trim()}（Cherry Studio · ${item.sourceId.split("::", 1)[0].slice(0, 8)}）`;
}

function cherryEffectiveApiKey(item: CherryProviderImportItem, existing?: CustomProvider) {
  return existing?.apiKey?.trim() || existing?.apiKeyConfigured ? existing.apiKey : item.apiKey;
}

export function providerFromCherry(
  item: CherryProviderImportItem,
  allItems: CherryProviderImportItem[],
  existing?: CustomProvider,
): CustomProvider {
  const apiKey = cherryEffectiveApiKey(item, existing);
  return {
    ...(existing ?? {}),
    id: cherryProviderId(item),
    name: existing?.name ?? cherryProviderName(item, allItems),
    type: item.providerType,
    baseUrl: item.baseUrl,
    isFullUrl: existing?.isFullUrl ?? false,
    ...(existing?.modelsUrl ? { modelsUrl: existing.modelsUrl } : {}),
    apiKey,
    apiKeyConfigured: apiKey.trim().length > 0 || existing?.apiKeyConfigured === true,
    models: existing?.models ?? [],
    activeModels: existing?.activeModels ?? [],
    customHeaders:
      existing?.customHeaders?.map((header) => ({ ...header })) ??
      item.customHeaders?.map((header) => ({ ...header })) ??
      [],
    requestFormat:
      item.providerType === "xai"
        ? "openai-responses"
        : item.providerType === "codex"
          ? item.requestFormat
          : undefined,
    reasoning: existing?.reasoning ?? "off",
    promptCachingEnabled:
      item.providerType === "deepseek"
        ? false
        : (existing?.promptCachingEnabled ??
          (item.providerType !== "gemini" && item.providerType !== "xai")),
    nativeWebSearchEnabled: existing?.nativeWebSearchEnabled ?? true,
    useSystemProxy: existing?.useSystemProxy ?? false,
    usageQuery: existing?.usageQuery ?? getDefaultUsageQueryConfig(),
  };
}

function isLikelyCherryChatModel(modelId: string) {
  const lower = modelId.toLowerCase();
  return ![
    "embedding",
    "rerank",
    "whisper",
    "realtime",
    "audio-preview",
    "audio-realtime",
    "image",
    "video",
    "banana",
    "dall-e",
    "imagen",
    "sora-",
    "veo-",
    "tts-",
  ].some((needle) => lower.includes(needle));
}

function CcsImportModal(props: {
  items: CcsProviderImportItem[];
  existingProviders: CustomProvider[];
  importing: boolean;
  result: string | null;
  onImport: (items: CcsProviderImportItem[]) => void;
  onClose: () => void;
}) {
  const { items, existingProviders, importing, result, onImport, onClose } = props;
  const { t } = useLocale();
  const existing = useMemo(
    () => new Set(existingProviders.map(ccsImportIdentity)),
    [existingProviders],
  );
  const rows = items;
  const [selected, setSelected] = useState<ReadonlySet<string>>(() => new Set());
  const selectedItems = rows.filter((item) => selected.has(ccsItemKey(item)));

  function toggle(item: CcsProviderImportItem) {
    const key = ccsItemKey(item);
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  return (
    <Dialog open onOpenChange={(open) => !open && !importing && onClose()}>
      <DialogContent
        className="flex h-dialog-34rem-dvh max-w-xl flex-col p-0"
        closeDisabled={importing}
        closeLabel={t("settings.close")}
        showCloseButton
      >
        <DialogHeader className="flex-row items-center gap-3 px-6">
          {sourceLogo("ccswitch", "size-9")}
          <div className="min-w-0 flex-1">
            <DialogTitle className="text-sm leading-normal">
              {t("providerImport.ccs.title")}
            </DialogTitle>
            <DialogDescription className="mt-0.5 text-xs">
              {t("providerImport.ccs.description")}
            </DialogDescription>
          </div>
        </DialogHeader>
        <DialogBody className="divide-y p-0 max-[820px]:p-0">
          {rows.length > 0 ? (
            rows.map((item) => {
              const identity = ccsImportIdentity({
                type: item.providerType,
                name: item.name,
                baseUrl: item.baseUrl,
              });
              const alreadyImported = existing.has(identity);
              const selectable = ccsProviderIsTransferable(item) && !alreadyImported;
              return (
                <label
                  key={ccsItemKey(item)}
                  className={cn(
                    "flex items-center gap-3 px-6 py-3",
                    selectable ? "cursor-pointer hover:bg-accent/40" : "opacity-55",
                  )}
                >
                  <input
                    type="checkbox"
                    checked={selectable && selected.has(ccsItemKey(item))}
                    disabled={!selectable || importing}
                    onChange={() => toggle(item)}
                  />
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-sm font-medium">{item.name}</div>
                    <div className="truncate text-xs text-muted-foreground">
                      {item.baseUrl || t("providerImport.noBaseUrl")}
                    </div>
                  </div>
                  {item.apiKey.trim() ? <Key className="size-3.5" /> : null}
                  {alreadyImported ? (
                    <span className="text-xs text-success">
                      {t("providerImport.alreadyImported")}
                    </span>
                  ) : null}
                </label>
              );
            })
          ) : (
            <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
              {t("providerImport.ccs.empty")}
            </div>
          )}
        </DialogBody>
        {result ? (
          <div className="flex items-start gap-2 border-t px-6 py-3 text-xs text-success">
            <CheckCircle2 className="mt-0.5 size-3.5 shrink-0" />
            <span>{result}</span>
          </div>
        ) : null}
        <DialogFooter className="px-6">
          <DialogActions>
            <Button variant="outline" onClick={onClose} disabled={importing}>
              {t("settings.close")}
            </Button>
            <Button
              className="gap-1.5"
              onClick={() => onImport(selectedItems)}
              disabled={importing || selectedItems.length === 0}
            >
              {importing ? (
                <Loader2 className="size-3.5 animate-spin" />
              ) : (
                <Download className="size-3.5" />
              )}
              {t("providerImport.ccs.import").replace("{count}", String(selectedItems.length))}
            </Button>
          </DialogActions>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** 桌面端复制内容：Base URL 与 API Key 各占一行，空值省略。 */
export function formatProviderCopyConfig(provider: Pick<CustomProvider, "baseUrl" | "apiKey">) {
  return [provider.baseUrl.trim(), provider.apiKey.trim()].filter(Boolean).join("\n");
}

/**
 * 供应商卡片上的一键复制按钮（仅桌面端）：把 Base URL 与 API Key 复制到
 * 剪贴板。WebUI 会对 API Key 做脱敏，因此 gateway 端的同名适配器返回 null。
 */
export function ProviderCopyConfigButton(props: {
  provider: Pick<CustomProvider, "baseUrl" | "apiKey">;
}) {
  const { provider } = props;
  const { t } = useLocale();
  return (
    <CopyButton
      value={formatProviderCopyConfig(provider)}
      label={t("settings.providerCopyConfig")}
      copiedLabel={t("settings.providerCopyConfigCopied")}
    />
  );
}

/** The desktop can import providers from local configuration files. */
export const providerImportAvailable = true;

export function ProviderSettingsExtension(props: {
  settings: AppSettings;
  setSettings: SetSettingsFn;
  triggerClassName?: string;
}) {
  const { settings, setSettings, triggerClassName } = props;
  const { t } = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [ccsResponse, setCcsResponse] = useState<CcsProvidersResponse | null>(null);
  const [cherryResponse, setCherryResponse] = useState<CherryProvidersResponse | null>(null);
  const [ccsModalOpen, setCcsModalOpen] = useState(false);
  const [cherryModalOpen, setCherryModalOpen] = useState(false);
  const [importing, setImporting] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [cherryDataPath, setCherryDataPath] = useState<string | null>(readCherryDataPath);

  async function scan() {
    setScanning(true);
    setMessage(null);
    try {
      const results = await Promise.allSettled([
        invoke<CcsProvidersResponse>("settings_list_ccswitch_providers"),
        cherryDataPath
          ? invoke<CherryProvidersResponse>("settings_list_cherry_studio_providers_from_path", {
              dataPath: cherryDataPath,
            })
          : invoke<CherryProvidersResponse>("settings_list_cherry_studio_providers"),
      ]);
      if (results[0].status === "fulfilled") setCcsResponse(results[0].value);
      if (results[1].status === "fulfilled") setCherryResponse(results[1].value);
      const errors = results
        .filter((result): result is PromiseRejectedResult => result.status === "rejected")
        .map((result) =>
          result.reason instanceof Error ? result.reason.message : String(result.reason),
        );
      if (errors.length > 0) setMessage(errors.join(t("providerImport.errorSeparator")));
    } finally {
      setScanning(false);
    }
  }

  function handleMenuOpenChange(open: boolean) {
    setMenuOpen(open);
    if (open && !ccsResponse && !cherryResponse && !scanning) void scan();
  }

  async function syncModels(providers: CustomProvider[]) {
    const results = await Promise.all(
      providers.map(async (provider) => {
        try {
          const models = await discoverProviderModels({
            type: provider.type,
            requestFormat: provider.requestFormat,
            baseUrl: provider.baseUrl,
            apiKey: provider.apiKey,
            useSystemProxy: provider.useSystemProxy,
            isFullUrl: provider.isFullUrl,
            modelsUrl: provider.modelsUrl,
            providerId: provider.id,
            customHeaders: provider.customHeaders,
          });
          return { id: provider.id, models, ok: true };
        } catch {
          return {
            id: provider.id,
            models: [] as ProviderModelConfig[],
            ok: false,
          };
        }
      }),
    );
    const resultById = new Map<string, (typeof results)[number]>();
    for (const result of results) {
      if (!resultById.has(result.id)) resultById.set(result.id, result);
    }
    setSettings((current) =>
      updateCustomProviders(
        current,
        current.customProviders.map((provider) => {
          const result = resultById.get(provider.id);
          if (!result?.ok) return provider;
          const models = mergeFetchedModels(result.models, provider.models);
          return {
            ...provider,
            models,
            activeModels: [
              ...provider.activeModels,
              ...models
                .filter((model) => !provider.models.some((existing) => existing.id === model.id))
                .map((model) => model.id),
            ],
          };
        }),
      ),
    );
    const failed = results.filter((result) => !result.ok).length;
    setMessage(
      failed > 0
        ? t("providerImport.ccsImportedPartial").replace("{failed}", String(failed))
        : t("providerImport.ccsImported"),
    );
  }

  function importCcs(items: CcsProviderImportItem[]) {
    if (items.length === 0 || importing) return;
    setImporting(true);
    const existingIds = new Set(settings.customProviders.map((provider) => provider.id));
    const existingIdentity = new Set(settings.customProviders.map(ccsImportIdentity));
    const imported = items.flatMap((item) => {
      const identity = ccsImportIdentity({
        type: item.providerType,
        name: item.name,
        baseUrl: item.baseUrl,
      });
      if (existingIdentity.has(identity) || !ccsProviderIsTransferable(item)) return [];
      existingIdentity.add(identity);
      return [providerFromCcs(item, existingIds)];
    });
    setSettings((current) => {
      return imported.length > 0
        ? updateCustomProviders(current, [...current.customProviders, ...imported])
        : current;
    });
    setMessage(t("providerImport.ccsImporting").replace("{count}", String(imported.length)));
    void syncModels(imported).finally(() => setImporting(false));
  }

  async function importCherry(items: CherryProviderImportItem[]) {
    if (importing) return;
    const importable = items.filter((item) => item.importable);
    if (importable.length === 0) return;
    setImporting(true);
    const allItems = cherryResponse?.providers ?? importable;
    const importedIds = importable.map(cherryProviderId);
    setSettings((current) => {
      const providers = [...current.customProviders];
      for (const item of importable) {
        const id = cherryProviderId(item);
        const index = providers.findIndex((provider) => provider.id === id);
        const provider = providerFromCherry(
          item,
          allItems,
          index >= 0 ? providers[index] : undefined,
        );
        if (index >= 0) providers[index] = provider;
        else providers.push(provider);
      }
      return updateCustomProviders(current, providers);
    });
    const results = await Promise.all(
      importable.map(async (item) => {
        const id = cherryProviderId(item);
        try {
          const provider = providerFromCherry(
            item,
            allItems,
            settings.customProviders.find((provider) => provider.id === id),
          );
          // K-brain redacts a saved key on reload. Use the imported key only for
          // this discovery request; keep the persisted provider key untouched.
          const discoveryApiKey = provider.apiKey.trim() || item.apiKey.trim();
          const models = (
            await discoverProviderModels({
              type: provider.type,
              requestFormat: provider.requestFormat,
              providerId: provider.id,
              baseUrl: provider.baseUrl,
              apiKey: discoveryApiKey,
              modelsUrl: provider.modelsUrl,
              isFullUrl: provider.isFullUrl,
              useSystemProxy: provider.useSystemProxy,
              customHeaders: provider.customHeaders,
            })
          ).filter((model) => isLikelyCherryChatModel(model.id));
          return { id, models, ok: true };
        } catch {
          return { id, models: [] as ProviderModelConfig[], ok: false };
        }
      }),
    );
    const importedIdSet = new Set(importedIds);
    const resultById = new Map<string, (typeof results)[number]>();
    for (const result of results) {
      if (!resultById.has(result.id)) resultById.set(result.id, result);
    }
    setSettings((current) =>
      updateCustomProviders(
        current,
        current.customProviders.map((provider) => {
          if (!importedIdSet.has(provider.id)) return provider;
          const result = resultById.get(provider.id);
          if (!result?.ok) return provider;
          const models = mergeFetchedModels(result.models, provider.models);
          return {
            ...provider,
            models,
            activeModels: [
              ...provider.activeModels,
              ...models
                .filter((model) => !provider.models.some((existing) => existing.id === model.id))
                .map((model) => model.id),
            ],
          };
        }),
      ),
    );
    const failed = results.filter((result) => !result.ok).length;
    setMessage(
      failed > 0
        ? t("providerImport.cherrySyncedPartial")
            .replace("{count}", String(importable.length))
            .replace("{failed}", String(failed))
        : t("providerImport.cherrySynced").replace("{count}", String(importable.length)),
    );
    setCherryModalOpen(false);
    setImporting(false);
  }

  async function chooseCherryDataDirectory() {
    const selected = await invoke<string | null>("system_pick_folder", {
      initial_workdir: cherryDataPath ?? cherryResponse?.dataPath ?? undefined,
    });
    if (!selected) return;
    setScanning(true);
    try {
      const response = await invoke<CherryProvidersResponse>(
        "settings_list_cherry_studio_providers_from_path",
        { dataPath: selected },
      );
      const resolvedPath = response.dataPath || selected;
      localStorage.setItem(CHERRY_DATA_PATH_STORAGE_KEY, resolvedPath);
      setCherryDataPath(resolvedPath);
      setCherryResponse(response);
    } finally {
      setScanning(false);
    }
  }

  function resetCherryDataDirectory() {
    localStorage.removeItem(CHERRY_DATA_PATH_STORAGE_KEY);
    setCherryDataPath(null);
    setScanning(true);
    void invoke<CherryProvidersResponse>("settings_list_cherry_studio_providers")
      .then(setCherryResponse)
      .finally(() => setScanning(false));
  }

  const ccsCount = ccsResponse?.providers.length ?? 0;
  const cherryCount = cherryResponse?.providers.filter((item) => item.importable).length ?? 0;

  return (
    <>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        className={triggerClassName}
        onClick={() => handleMenuOpenChange(true)}
        aria-label={t("settings.importProviders")}
      >
        <Download className="size-3.5" />
        {t("settings.importProviders")}
      </Button>
      <Dialog open={menuOpen} onOpenChange={handleMenuOpenChange}>
        <DialogContent className="max-w-md" showCloseButton closeLabel={t("settings.close")}>
          <DialogHeader>
            <DialogTitle>{t("settings.importProviders")}</DialogTitle>
            <DialogDescription>{t("providerImport.chooseSource")}</DialogDescription>
          </DialogHeader>
          <DialogBody className="space-y-3">
            <Button
              variant="ghost"
              disabled={scanning || ccsCount === 0}
              onClick={() => {
                setMenuOpen(false);
                setCcsModalOpen(true);
              }}
              className="h-auto w-full justify-start gap-3 rounded-xl bg-settings-tile p-4 text-left"
            >
              {sourceLogo("ccswitch", "size-9")}
              <span className="min-w-0 flex-1">
                <span className="block font-medium">CC Switch</span>
                <span className="block text-xs text-muted-foreground">
                  {t("providerImport.ccsFound").replace("{count}", String(ccsCount))}
                </span>
              </span>
            </Button>
            <Button
              variant="ghost"
              disabled={scanning || cherryCount === 0}
              onClick={() => {
                setMenuOpen(false);
                setCherryModalOpen(true);
              }}
              className="h-auto w-full justify-start gap-3 rounded-xl bg-settings-tile p-4 text-left"
            >
              {sourceLogo("cherry", "size-9")}
              <span className="min-w-0 flex-1">
                <span className="block font-medium">Cherry Studio</span>
                <span className="block text-xs text-muted-foreground">
                  {t("providerImport.cherryFound").replace("{count}", String(cherryCount))}
                </span>
              </span>
            </Button>
            {message && (
              <p role="status" className="text-xs text-muted-foreground">
                {message}
              </p>
            )}
          </DialogBody>
          <DialogFooter>
            <RefreshButton
              aria-busy={scanning}
              variant="ghost"
              onClick={() => void scan()}
              disabled={scanning}
            >
              <RefreshCw data-refresh-icon className={cn("size-4", scanning && "animate-spin")} />
              {scanning ? t("providerImport.scanning") : t("providerImport.rescan")}
            </RefreshButton>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {ccsModalOpen ? (
        <CcsImportModal
          items={ccsResponse?.providers ?? []}
          existingProviders={settings.customProviders}
          importing={importing}
          result={message}
          onImport={importCcs}
          onClose={() => setCcsModalOpen(false)}
        />
      ) : null}
      {cherryModalOpen && cherryResponse ? (
        <CherryStudioImportModal
          initialType={
            cherryResponse.providers.find((item) => item.importable)?.providerType ?? "claude_code"
          }
          response={cherryResponse}
          importing={importing}
          scanning={scanning}
          dataPath={cherryDataPath}
          isExisting={(item) =>
            settings.customProviders.some((provider) => provider.id === cherryProviderId(item))
          }
          onChooseDataDirectory={() => void chooseCherryDataDirectory()}
          onResetDataDirectory={resetCherryDataDirectory}
          onConfirm={(items) => void importCherry(items)}
          onClose={() => setCherryModalOpen(false)}
        />
      ) : null}
    </>
  );
}
