import type {
  ProviderProbeInput,
  ProviderProbeResult,
} from "@liveagent/ui/lib/diagnostics/probeResults";
import {
  PROVIDER_PROBE_UNSUPPORTED_CODE,
  parseProviderProbeResult,
} from "@liveagent/ui/lib/providers/providerProbe";
import { normalizeProviderModelConfigs } from "@liveagent/ui/lib/settings";
import type { ProviderModelDiscoveryInput } from "@liveagent/ui/pages/settings/providerSettingsAdapter";
import { getGatewayWebSocketClient } from "../lib/gatewaySocket";
import type { GatewayProviderProbeAnswer } from "../lib/gatewayTypes";
import type { AppSettings, CustomProvider, ProviderModelConfig } from "../lib/settings";
import { loadToken } from "../lib/storage";
import type { SettingsSectionProps } from "../pages/settings/types";

export async function discoverProviderModels(
  input: ProviderModelDiscoveryInput,
): Promise<ProviderModelConfig[]> {
  const response = await getGatewayWebSocketClient(loadToken().trim()).getProviderModels(
    input.type,
    input.baseUrl,
    input.apiKey,
    input.useSystemProxy === true,
    input.modelsUrl ?? "",
    input.providerId ?? "",
    input.isFullUrl,
    input.customHeaders,
    input.requestFormat,
  );
  const models = Array.isArray(response)
    ? response
    : response && typeof response === "object"
      ? (response as { models?: unknown }).models
      : undefined;
  if (!Array.isArray(models)) throw new Error("Malformed provider model discovery response");
  return normalizeProviderModelConfigs(models, input.type);
}

/** Thrown by `probeProvider` when the backend (or the desktop app relaying to
 *  it) predates the connection probe; `isProviderProbeUnsupportedError` reads it. */
function probeUnsupportedError(): Error {
  return Object.assign(new Error("The backend does not support connection probes"), {
    name: "ProviderProbeUnsupportedError",
    code: PROVIDER_PROBE_UNSUPPORTED_CODE,
  });
}

/** The shared hook shows "checking" until this settles, so it must settle. */
const PROBE_CHECK_TIMEOUT_MS = 5_000;

/** The Gateway refuses the request outright when the desktop app is too old. */
function isDesktopProbeRejection(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes("does not support connection diagnostics");
}

/**
 * Tests a provider connection from the backend's side (DNS, connect, TLS,
 * models, chat), over the same TLS stack and proxy route a chat request takes.
 * A failed step is a result, not an exception; only an unsupported backend or a
 * request that never reached it throws.
 */
export async function probeProvider(input: ProviderProbeInput): Promise<ProviderProbeResult> {
  let answer: GatewayProviderProbeAnswer;
  try {
    answer = await getGatewayWebSocketClient(loadToken().trim()).providerProbe({
      type: input.type,
      baseUrl: input.baseUrl,
      apiKey: input.apiKey,
      useSystemProxy: input.useSystemProxy,
      modelsUrl: input.modelsUrl,
      providerId: input.providerId,
      isFullUrl: input.isFullUrl,
      customHeaders: input.customHeaders,
      requestFormat: input.requestFormat,
      model: input.model,
    });
  } catch (error) {
    throw isDesktopProbeRejection(error) ? probeUnsupportedError() : error;
  }
  if (!answer.available) throw probeUnsupportedError();
  return parseProviderProbeResult(answer.probe);
}

/**
 * Whether "Test connection" can run. Resolves false only when the backend, or
 * the desktop app relaying to it, positively reports no support. When the check
 * itself fails (agent offline, socket error) or takes longer than five seconds
 * it rejects: "could not check" is not "unsupported". Never touches the provider.
 */
export async function providerProbeAvailable(): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("Timed out checking for connection probe support")),
      PROBE_CHECK_TIMEOUT_MS,
    );
  });
  try {
    return await Promise.race([
      getGatewayWebSocketClient(loadToken().trim()).providerProbeAvailable(),
      timeout,
    ]);
  } catch (error) {
    if (isDesktopProbeRejection(error)) return false;
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/** WebUI 会脱敏 API Key，复制配置按钮仅在桌面端提供。 */
export function ProviderCopyConfigButton(_props: {
  provider: Pick<CustomProvider, "baseUrl" | "apiKey">;
}) {
  return null;
}

/** Importing local configuration files needs the desktop app. */
export const providerImportAvailable = false;

export function ProviderSettingsExtension(_props: {
  settings: AppSettings;
  setSettings: SettingsSectionProps["setSettings"];
  triggerClassName?: string;
}) {
  return null;
}

export const providerCredentialsRedacted = true;

/** WebUI 永不下发明文 API Key：远程端没有查看已保存密钥的入口。 */
export async function revealStoredProviderApiKey(_providerId: string): Promise<string | null> {
  return null;
}
