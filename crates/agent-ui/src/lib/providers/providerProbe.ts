/**
 * Pure helpers for the provider "Test connection" result: reading the backend
 * answer, the fixed step order, labels and the hints shown under a result.
 * Wire types and the remembered results live in lib/diagnostics/probeResults.
 */
import "@liveagent/ui/i18n/namespaces/settings";
import type {
  ProviderProbeAddressClass,
  ProviderProbeResult,
  ProviderProbeStep,
  ProviderProbeStepName,
} from "@liveagent/ui/lib/diagnostics/probeResults";

export const PROVIDER_PROBE_STEP_NAMES: readonly ProviderProbeStepName[] = [
  "dns",
  "connect",
  "tls",
  "models",
  "chat",
];

export const PROVIDER_PROBE_STEP_LABEL_KEYS: Record<ProviderProbeStepName, string> = {
  dns: "settings.providerProbe.step.dns",
  connect: "settings.providerProbe.step.connect",
  tls: "settings.providerProbe.step.tls",
  models: "settings.providerProbe.step.models",
  chat: "settings.providerProbe.step.chat",
};

type ProviderProbeStepStatus = "ok" | "failed" | "skipped";

export const PROVIDER_PROBE_STATUS_LABEL_KEYS: Record<ProviderProbeStepStatus, string> = {
  ok: "settings.providerProbe.status.ok",
  failed: "settings.providerProbe.status.failed",
  skipped: "settings.providerProbe.status.skipped",
};

export const PROVIDER_PROBE_ADDRESS_CLASS_LABEL_KEYS: Record<ProviderProbeAddressClass, string> = {
  loopback: "settings.providerProbe.addressClass.loopback",
  private: "settings.providerProbe.addressClass.private",
  public: "settings.providerProbe.addressClass.public",
  unknown: "settings.providerProbe.addressClass.unknown",
};

type ProviderProbeRoute = ProviderProbeResult["proxy"]["route"];

export const PROVIDER_PROBE_ROUTE_LABEL_KEYS: Record<ProviderProbeRoute, string> = {
  direct: "settings.providerProbe.route.direct",
  proxy: "settings.providerProbe.route.proxy",
  invalid: "settings.providerProbe.route.invalid",
};

type ProviderProbeHint = "lanViaProxy" | "untrustedCertificate" | "proxyInvalid";

export const PROVIDER_PROBE_HINT_KEYS: Record<ProviderProbeHint, string> = {
  lanViaProxy: "settings.providerProbe.hint.lanViaProxy",
  untrustedCertificate: "settings.providerProbe.hint.untrustedCertificate",
  proxyInvalid: "settings.providerProbe.hint.proxyInvalid",
};

export function providerProbeStepStatus(
  step: Pick<ProviderProbeStep, "ok" | "skipped">,
): ProviderProbeStepStatus {
  if (step.skipped) return "skipped";
  return step.ok ? "ok" : "failed";
}

/** The five steps in their fixed order; one the backend left out reads as skipped. */
export function providerProbeSteps(
  result: Pick<ProviderProbeResult, "steps">,
): ProviderProbeStep[] {
  return PROVIDER_PROBE_STEP_NAMES.map(
    (name) => result.steps.find((step) => step.name === name) ?? { name, ok: false, skipped: true },
  );
}

/** "12 ms" below a second, "1.2 s" from there; empty when the step has no duration. */
export function formatProviderProbeDuration(durationMs: number | undefined): string {
  if (typeof durationMs !== "number" || !Number.isFinite(durationMs) || durationMs < 0) return "";
  if (durationMs < 1000) return `${Math.round(durationMs)} ms`;
  return `${(durationMs / 1000).toFixed(1)} s`;
}

/** Go reports every certificate verification failure with an `x509:` or "certificate" text. */
export function isCertificateTrustError(text: string | undefined): boolean {
  return /x509|certificate/i.test(text ?? "");
}

/** Hints under a result, in the order they are shown. */
export function providerProbeHints(result: ProviderProbeResult): ProviderProbeHint[] {
  const hints: ProviderProbeHint[] = [];
  if (result.proxy.route === "invalid") hints.push("proxyInvalid");
  if (result.addressClass === "private" && result.proxy.route === "proxy") {
    hints.push("lanViaProxy");
  }
  const tls = result.steps.find((step) => step.name === "tls");
  if (tls && providerProbeStepStatus(tls) === "failed" && isCertificateTrustError(tls.error)) {
    hints.push("untrustedCertificate");
  }
  return hints;
}

/**
 * Model for the chat step: the one open in the editor, otherwise the first
 * enabled one in list order. Undefined leaves the choice to the backend.
 */
export function pickProviderProbeModel(
  orderedModelIds: readonly string[],
  activeModelIds: ReadonlySet<string>,
  selectedModelId?: string | null,
): string | undefined {
  const selected = selectedModelId?.trim();
  if (selected) return selected;
  return orderedModelIds.find((id) => activeModelIds.has(id));
}

/**
 * `code` on the error both host adapters throw from `probeProvider` when the
 * backend has no probe route (a K-brain from before `provider_probe`).
 */
export const PROVIDER_PROBE_UNSUPPORTED_CODE = "provider_probe_unsupported";

export function isProviderProbeUnsupportedError(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === PROVIDER_PROBE_UNSUPPORTED_CODE
  );
}

type JsonObject = Record<string, unknown>;

function isObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function readStep(value: unknown): ProviderProbeStep | null {
  if (!isObject(value)) return null;
  const name = PROVIDER_PROBE_STEP_NAMES.find((candidate) => candidate === value.name);
  if (!name) return null;
  const durationMs = finiteNumber(value.durationMs);
  const detail = text(value.detail);
  const error = text(value.error);
  const errorCode = text(value.errorCode);
  const status = finiteNumber(value.status);
  return {
    name,
    ok: value.ok === true,
    skipped: value.skipped === true,
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(detail ? { detail } : {}),
    ...(error ? { error } : {}),
    ...(errorCode ? { errorCode } : {}),
    ...(status === undefined ? {} : { status }),
  };
}

function readTls(value: unknown): ProviderProbeResult["tls"] {
  if (!isObject(value)) return undefined;
  const version = text(value.version);
  const issuer = text(value.issuer);
  const subject = text(value.subject);
  const notAfter = text(value.notAfter);
  return {
    ...(version ? { version } : {}),
    ...(issuer ? { issuer } : {}),
    ...(subject ? { subject } : {}),
    ...(notAfter ? { notAfter } : {}),
  };
}

/**
 * Reads the body of `POST /v1/settings/providers/{id}/probe`. Only a body
 * without a `steps` list is refused; unknown steps are dropped and unknown
 * enum values fall back to the neutral one, so a newer backend still renders.
 */
export function parseProviderProbeResult(value: unknown): ProviderProbeResult {
  if (!isObject(value) || !Array.isArray(value.steps)) {
    throw new Error("Malformed provider probe response");
  }
  const steps = value.steps
    .map(readStep)
    .filter((step): step is ProviderProbeStep => step !== null);
  const proxy = isObject(value.proxy) ? value.proxy : {};
  const addressClass = (["loopback", "private", "public"] as const).find(
    (candidate) => candidate === value.addressClass,
  );
  const route = (["direct", "proxy", "invalid"] as const).find(
    (candidate) => candidate === proxy.route,
  );
  const tls = readTls(value.tls);
  return {
    providerId: text(value.providerId) ?? "",
    endpoint: text(value.endpoint) ?? "",
    addressClass: addressClass ?? "unknown",
    proxy: {
      mode: proxy.mode === "standalone" ? "standalone" : "managed",
      route: route ?? "direct",
      useSystemProxy: proxy.useSystemProxy === true,
    },
    ...(tls ? { tls } : {}),
    steps,
    ok:
      typeof value.ok === "boolean"
        ? value.ok
        : steps.every((step) => step.skipped || step.ok),
  };
}
