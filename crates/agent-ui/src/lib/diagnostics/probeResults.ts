/**
 * Provider connectivity probe: wire types and the in-memory store of the
 * latest result per provider.
 *
 * The probe runs inside K-brain (`POST /v1/settings/providers/{id}/probe`), so
 * it exercises the same TLS stack and proxy route as a real chat request.
 * Results are kept only in memory and enter a diagnostics bundle when the user
 * exports one.
 */

export type ProviderProbeStepName = "dns" | "connect" | "tls" | "models" | "chat";

export type ProviderProbeStep = {
  name: ProviderProbeStepName;
  ok: boolean;
  skipped: boolean;
  durationMs?: number;
  detail?: string;
  /** Redacted by the backend, at most 500 characters. */
  error?: string;
  /** Same vocabulary as `error_detail.kind`. */
  errorCode?: string;
  /** HTTP status, for the `models` and `chat` steps. */
  status?: number;
};

export type ProviderProbeAddressClass = "loopback" | "private" | "public" | "unknown";

export type ProviderProbeResult = {
  providerId: string;
  /** Scheme, host and port only. */
  endpoint: string;
  addressClass: ProviderProbeAddressClass;
  proxy: {
    mode: "managed" | "standalone";
    route: "direct" | "proxy" | "invalid";
    useSystemProxy: boolean;
  };
  tls?: { version?: string; issuer?: string; subject?: string; notAfter?: string };
  steps: ProviderProbeStep[];
  ok: boolean;
};

/** Same draft the model discovery call takes, plus the model for the chat step. */
export type ProviderProbeInput = {
  providerId?: string;
  type: string;
  requestFormat?: string;
  baseUrl: string;
  apiKey?: string;
  useSystemProxy?: boolean;
  isFullUrl?: boolean;
  modelsUrl?: string;
  customHeaders?: ReadonlyArray<{ key: string; value: string }>;
  model?: string;
};

export type RememberedProbeResult = { at: number; result: ProviderProbeResult };

const MAX_REMEMBERED = 16;
const results = new Map<string, RememberedProbeResult>();

export function rememberProbeResult(
  providerId: string,
  result: ProviderProbeResult,
  now: number = Date.now(),
): void {
  const id = providerId.trim() || "draft";
  results.delete(id);
  results.set(id, { at: now, result });
  if (results.size > MAX_REMEMBERED) {
    const oldest = results.keys().next().value;
    if (oldest !== undefined) results.delete(oldest);
  }
}

/** Latest probe per provider, oldest first. */
export function recentProbeResults(): Array<{ providerId: string } & RememberedProbeResult> {
  return [...results.entries()].map(([providerId, entry]) => ({ providerId, ...entry }));
}

export function clearProbeResults(): void {
  results.clear();
}

/** The first step that ran and failed, if any. */
export function firstFailedProbeStep(result: ProviderProbeResult): ProviderProbeStep | undefined {
  return result.steps.find((step) => !step.skipped && !step.ok);
}
