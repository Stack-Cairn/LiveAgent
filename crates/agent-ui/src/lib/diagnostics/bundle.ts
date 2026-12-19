/**
 * Diagnostics bundle assembly.
 *
 * The bundle is built from an allowlist: each file states exactly which fields
 * it carries, and everything still passes through `redactJson`/`redactText`
 * as a second line of defence. Nothing here reads conversations, prompts,
 * agent templates, SSH host credentials or file contents.
 */
import type { KBrainHealth } from "../kbrain/health";
import type { AppSettings } from "../settings/types";
import { type AddressClass, classifyEndpointAddress } from "./addressClass";
import { firstFailedProbeStep, type ProviderProbeResult } from "./probeResults";
import { TURN_FAILURE_SOURCE } from "./recentErrors";
import {
  emptyRedactionCounts,
  mergeRedactionCounts,
  type RedactionCounts,
  redactJson,
  redactText,
  totalRedactions,
  urlOrigin,
  urlWithoutSecrets,
} from "./redact";

export type DiagnosticsHost = "desktop" | "webui" | "browser";

export type DiagnosticsLogEntry = {
  at: number;
  level: "error" | "warn" | "info";
  source: string;
  message: string;
  /**
   * What the in-memory capture already removed from this entry. Entries are
   * scrubbed when recorded, so the bundle adds these to its tally; the field
   * itself is never written to the bundle.
   */
  redactions?: RedactionCounts;
};

export type DiagnosticsLogFile = {
  /** File name inside `logs/`, e.g. `k-brain.log`. */
  name: string;
  content: string;
  /** True when only the tail of a longer file is included. */
  truncated: boolean;
  /** Size of the file on disk before trimming. */
  originalBytes: number;
};

export type DiagnosticsConnection = {
  state: "connected" | "unreachable" | "unknown";
  endpoint?: string;
  latencyMs?: number;
  error?: string;
};

/**
 * The app proxy as the host applies it. Never carries the proxy user name or
 * password, only whether credentials are configured.
 */
export type DiagnosticsProxyStatus = {
  state: "disabled" | "enabled" | "invalid";
  kind?: "http" | "socks5";
  /** `host:port`. */
  target?: string;
  authConfigured?: boolean;
  /** Why the configuration is invalid. */
  reason?: string;
};

/** One remembered "test connection" result (see `probeResults.ts`). */
export type DiagnosticsProbeEntry = {
  providerId: string;
  at: number;
  result: ProviderProbeResult;
};

export type DiagnosticsInput = {
  generatedAt: Date;
  host: DiagnosticsHost;
  app: {
    version: string;
    build?: string;
    channel?: string;
    os?: string;
    osVersion?: string;
    arch?: string;
    userAgent?: string;
    locale?: string;
  };
  kbrain: {
    health: KBrainHealth | null;
    healthError?: string;
    connection: DiagnosticsConnection;
  };
  settings: AppSettings | null;
  sessionCount?: number | null;
  recentErrors: readonly DiagnosticsLogEntry[];
  appLog: readonly DiagnosticsLogEntry[];
  logFiles: readonly DiagnosticsLogFile[];
  /** Home directories to fold to `~`; generic home patterns are always folded. */
  homeDirs: readonly string[];
  dataRoot?: string;
  /** Effective app proxy, reported by the desktop host; absent on other hosts. */
  proxy?: DiagnosticsProxyStatus;
  /** Latest connection probe per provider; each becomes `providers/<id>-probe.json`. */
  probeResults?: readonly DiagnosticsProbeEntry[];
};

export type DiagnosticsFile = {
  path: string;
  content: string;
  bytes: number;
};

export type DiagnosticsBundle = {
  fileName: string;
  files: DiagnosticsFile[];
  redactions: RedactionCounts;
  summary: string;
};

/** Upper bound of log text in one bundle (all log files together). */
export const DIAGNOSTICS_LOG_BUDGET_BYTES = 4 * 1024 * 1024;
export const DIAGNOSTICS_MAX_LOG_ENTRIES = 400;
const MAX_ENTRY_CHARS = 2000;
const SUMMARY_ERROR_ENTRIES = 5;
const SUMMARY_ERROR_CHARS = 500;
/** Failed turns are listed first, so other errors cannot push them out of the summary. */
const SUMMARY_TURN_ENTRIES = 3;
/** Other errors are taken from around the last failed turn: this long before it … */
const SUMMARY_ERROR_WINDOW_BEFORE_MS = 10 * 60_000;
/** … and this long after it, for errors the failure itself set off. */
const SUMMARY_ERROR_WINDOW_AFTER_MS = 60_000;
const SUMMARY_PROBE_ENTRIES = 8;
const SUMMARY_PROBE_ERROR_CHARS = 200;

const encoder = new TextEncoder();

function byteLength(text: string): number {
  return encoder.encode(text).length;
}

/** Keeps the last `maxBytes` of text, cut at a line boundary when possible. */
export function tailText(text: string, maxBytes: number): { text: string; truncated: boolean } {
  const bytes = encoder.encode(text);
  if (bytes.length <= maxBytes) return { text, truncated: false };
  let tail = new TextDecoder().decode(bytes.subarray(bytes.length - maxBytes));
  // Drop a split UTF-8 sequence and the partial first line.
  tail = tail.replace(/^�+/, "");
  const newline = tail.indexOf("\n");
  if (newline >= 0 && newline < tail.length - 1) tail = tail.slice(newline + 1);
  return { text: tail, truncated: true };
}

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function diagnosticsFileName(at: Date): string {
  const stamp = `${at.getUTCFullYear()}${pad(at.getUTCMonth() + 1)}${pad(at.getUTCDate())}-${pad(at.getUTCHours())}${pad(at.getUTCMinutes())}${pad(at.getUTCSeconds())}`;
  return `liveagent-diagnostics-${stamp}.zip`;
}

function providerSummary(settings: AppSettings) {
  return settings.customProviders.map((provider) => ({
    id: provider.id,
    name: provider.name,
    type: provider.type,
    endpoint: urlWithoutSecrets(provider.baseUrl),
    modelsEndpoint: provider.modelsUrl ? urlWithoutSecrets(provider.modelsUrl) : undefined,
    isFullUrl: provider.isFullUrl,
    requestFormat: provider.requestFormat,
    apiKeyConfigured: Boolean(provider.apiKeyConfigured || provider.apiKey),
    customHeaderNames: (provider.customHeaders ?? []).map((header) => header.key),
    useSystemProxy: provider.useSystemProxy,
    models: provider.models.map((model) => model.id),
    activeModels: [...provider.activeModels],
    usageQueryEnabled: provider.usageQuery?.enabled ?? false,
  }));
}

function mcpSummary(settings: AppSettings) {
  return settings.mcp.servers
    .filter((server) => server.enabled)
    .map((server) => ({
      id: server.id,
      transport: server.transport,
      // stdio: the program name only; arguments, cwd and env may carry secrets.
      command:
        server.transport === "stdio"
          ? (server.command.trim().split(/\s+/)[0]?.split(/[\\/]/).pop() ?? "")
          : undefined,
      endpoint: server.transport === "stdio" ? undefined : urlOrigin(server.url),
      authType: server.auth?.type ?? "none",
      headerNames: Object.keys(server.headers ?? {}),
      envNames: Object.keys(server.env ?? {}),
      timeoutMs: server.timeoutMs,
      selected: settings.mcp.selected.includes(server.id),
    }));
}

type ProxySnapshot = DiagnosticsProxyStatus & { source: "host" | "settings" };

/**
 * The proxy section of the bundle. The host's answer wins because it is what
 * requests really use (including the `invalid` state); without one the saved
 * settings are described. Only the allowlisted fields are copied, so a user
 * name or password cannot ride along.
 */
function proxySnapshot(input: DiagnosticsInput): ProxySnapshot | null {
  const reported = input.proxy;
  if (reported) {
    return {
      source: "host",
      state: reported.state,
      ...(reported.kind ? { kind: reported.kind } : {}),
      ...(reported.target ? { target: reported.target } : {}),
      ...(reported.authConfigured === undefined
        ? {}
        : { authConfigured: Boolean(reported.authConfigured) }),
      ...(reported.reason ? { reason: reported.reason } : {}),
    };
  }
  const saved = input.settings?.system.systemProxy;
  if (!saved) return null;
  if (!saved.enabled) return { source: "settings", state: "disabled" };
  return {
    source: "settings",
    state: "enabled",
    kind: saved.type === "socks5" ? "socks5" : "http",
    target: `${saved.host.trim()}:${saved.port}`,
    authConfigured: Boolean(saved.username || saved.password || saved.passwordConfigured),
  };
}

function proxyLine(proxy: ProxySnapshot | null): string {
  if (!proxy) return "unknown";
  const origin = proxy.source === "settings" ? " [from settings]" : "";
  if (proxy.state === "disabled") return `disabled${origin}`;
  if (proxy.state === "invalid") {
    return `invalid${proxy.reason ? ` - ${proxy.reason}` : ""}${origin}`;
  }
  const auth = proxy.authConfigured ? " (auth configured)" : "";
  return `enabled ${proxy.kind ?? "http"} ${proxy.target ?? "unknown"}${auth}${origin}`;
}

type SelectedProviderFacts = {
  providerId: string;
  model: string;
  type: string;
  endpoint: string;
  addressClass: AddressClass;
  useSystemProxy: boolean;
};

/** The provider behind the selected model: the one a failing chat request uses. */
function selectedProviderFacts(settings: AppSettings): SelectedProviderFacts | null {
  const selected = settings.selectedModel;
  if (!selected) return null;
  const provider = settings.customProviders.find(
    (candidate) => candidate.id === selected.customProviderId,
  );
  if (!provider) return null;
  return {
    providerId: provider.id,
    model: selected.model,
    type: provider.type,
    endpoint: urlWithoutSecrets(provider.baseUrl),
    addressClass: classifyEndpointAddress(provider.baseUrl),
    useSystemProxy: Boolean(provider.useSystemProxy),
  };
}

/** Collapses whitespace so one entry stays on one summary line, then clips it. */
function oneLine(text: string, maxChars: number): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > maxChars ? `${flat.slice(0, maxChars)}…` : flat;
}

function probeSummaryLine(entry: DiagnosticsProbeEntry): string {
  const head = `  - ${entry.providerId} @ ${new Date(entry.at).toISOString()}:`;
  const failed = firstFailedProbeStep(entry.result);
  if (!failed) return `${head} ${entry.result.ok ? "ok" : "failed"}`;
  const status = failed.status ? ` HTTP ${failed.status}` : "";
  const error = failed.error ? ` - ${oneLine(failed.error, SUMMARY_PROBE_ERROR_CHARS)}` : "";
  return `${head} failed at ${failed.name}${status}${error}`;
}

/** A file name part the native zip writer accepts: `[A-Za-z0-9._-]`, no leading dot. */
function probeFileStem(providerId: string, taken: Set<string>): string {
  const base =
    providerId
      .replace(/[^A-Za-z0-9._-]/g, "_")
      .replace(/^\.+/, "")
      .slice(0, 80) || "provider";
  let stem = base;
  for (let index = 2; taken.has(stem); index += 1) stem = `${base}-${index}`;
  taken.add(stem);
  return stem;
}

function settingsSnapshot(settings: AppSettings, proxy: ProxySnapshot | null) {
  const { system, customSettings } = settings;
  return {
    theme: settings.theme,
    locale: settings.locale,
    closeWindowBehavior: settings.closeWindowBehavior,
    selectedModel: settings.selectedModel
      ? { providerId: settings.selectedModel.customProviderId, model: settings.selectedModel.model }
      : null,
    system: {
      executionMode: system.executionMode,
      commandSafetyMode: system.commandSafetyMode,
      browserAutomationMode: system.browserAutomationMode,
      defaultTimeZone: system.defaultTimeZone,
      toolPolicyOverrides: Object.keys(system.toolPolicies ?? {}).length,
      cuaAllowSelfTargeting: system.cuaAllowSelfTargeting ?? false,
    },
    proxy,
    ui: {
      runNotifications: customSettings.runNotifications,
      runCompletionSound: customSettings.runCompletionSound,
      promptClarifyEnabled: customSettings.promptClarifyEnabled,
      composerContextDisplay: customSettings.composerContextDisplay,
      fontScale: customSettings.fontScale,
      customFonts: Boolean(
        customSettings.interfaceFontFamily ||
          customSettings.chatFontFamily ||
          customSettings.codeFontFamily,
      ),
    },
    remote: {
      enabled: settings.remote.enabled,
      managedLocal: settings.remote.managedLocal,
      autoReconnect: settings.remote.autoReconnect,
      gatewayConfigured: Boolean(settings.remote.gatewayUrl),
      webTerminal: settings.remote.enableWebTerminal,
      webSshTerminal: settings.remote.enableWebSshTerminal,
      webGit: settings.remote.enableWebGit,
      webTunnels: settings.remote.enableWebTunnels,
    },
    speechToText: { enabled: settings.stt.enabled, provider: settings.stt.provider ?? null },
    updates: { includePrereleases: settings.updates.includePrereleases },
    failover: Object.fromEntries(
      Object.entries(settings.modelFailover).map(([vendor, value]) => [
        vendor,
        { enabled: value.enabled, queueLength: value.queue.length },
      ]),
    ),
    chatRuntime: {
      thinkingEnabled: settings.chatRuntimeControls.thinkingEnabled,
      nativeWebSearchEnabled: settings.chatRuntimeControls.nativeWebSearchEnabled,
      planModeEnabled: settings.chatRuntimeControls.planModeEnabled,
      reasoning: settings.chatRuntimeControls.reasoning,
    },
    counts: {
      providers: settings.customProviders.length,
      mcpServers: settings.mcp.servers.length,
      promptTemplates: settings.agents.length,
      sshHosts: settings.ssh.hosts.length,
    },
  };
}

function workspaceSummary(settings: AppSettings, sessionCount: number | null | undefined) {
  const projects = settings.system.workspaceProjects;
  const byKind: Record<string, number> = {};
  for (const project of projects) byKind[project.kind] = (byKind[project.kind] ?? 0) + 1;
  return {
    workspaces: projects.length,
    byKind,
    groups: settings.system.workspaceProjectGroups.length,
    archived: settings.system.archivedWorkspaceProjectPaths.length,
    missing: settings.system.missingWorkspaceProjectPaths.length,
    sessions: sessionCount ?? null,
  };
}

type SummaryErrorLine = { entry: DiagnosticsLogEntry; repeats: number };

/**
 * Picks the errors the summary lists. Failed turns come first. The rest is
 * limited to the minutes around the last failed turn, with repeats of one
 * message merged into a single line. Without a failed turn there is nothing to
 * anchor a window on, so the latest distinct errors are listed.
 */
export function selectSummaryErrors(entries: readonly DiagnosticsLogEntry[]): SummaryErrorLine[] {
  // By time, not by arrival: a replayed terminal event records an old failure late.
  const ordered = [...entries].sort((left, right) => left.at - right.at);
  const turns = ordered
    .filter((entry) => entry.source === TURN_FAILURE_SOURCE)
    .slice(-SUMMARY_TURN_ENTRIES);
  const anchor = turns.at(-1)?.at;
  const merged = new Map<string, SummaryErrorLine>();
  for (const entry of ordered) {
    if (entry.source === TURN_FAILURE_SOURCE) continue;
    if (
      anchor != null &&
      (entry.at < anchor - SUMMARY_ERROR_WINDOW_BEFORE_MS ||
        entry.at > anchor + SUMMARY_ERROR_WINDOW_AFTER_MS)
    ) {
      continue;
    }
    const key = `${entry.source}\n${entry.message}`;
    const repeats = (merged.get(key)?.repeats ?? 0) + 1;
    // Re-inserting keeps the map ordered by each message's latest occurrence.
    merged.delete(key);
    merged.set(key, { entry, repeats });
  }
  return [
    ...turns.map((entry) => ({ entry, repeats: 1 })),
    ...[...merged.values()].slice(-SUMMARY_ERROR_ENTRIES),
  ];
}

/** Drops the capture-side tally from an entry and adds it to the bundle tally. */
function exportEntry(entry: DiagnosticsLogEntry, counts: RedactionCounts) {
  const { redactions, ...rest } = entry;
  if (redactions) mergeRedactionCounts(counts, redactions);
  return rest;
}

function formatEntries(entries: readonly DiagnosticsLogEntry[], limit: number): string {
  return entries
    .slice(-limit)
    .map((entry) => {
      const message =
        entry.message.length > MAX_ENTRY_CHARS
          ? `${entry.message.slice(0, MAX_ENTRY_CHARS)}…`
          : entry.message;
      return `${new Date(entry.at).toISOString()} ${entry.level.toUpperCase().padEnd(5)} [${entry.source}] ${message}`;
    })
    .join("\n");
}

function healthSnapshot(health: KBrainHealth | null, error?: string) {
  if (!health) return { available: false, error: error ?? null };
  return {
    available: true,
    legacy: health.legacy,
    protocol: health.protocol,
    build: health.build,
    startupContract: health.startupContract,
    instanceId: health.instanceId,
    capabilityRevision: health.capabilityRevision,
    capabilities: health.capabilities,
  };
}

function healthVersion(health: KBrainHealth | null): string {
  if (!health) return "unavailable";
  if (health.build?.version) {
    const channel = health.build.channel ? ` (${health.build.channel})` : "";
    return `${health.build.version}${channel}`;
  }
  return health.legacy ? "legacy" : "unknown";
}

function buildSummary(
  input: DiagnosticsInput,
  redactions: RedactionCounts,
  fileCount: number,
): string {
  const settings = input.settings;
  const lines = [
    "LiveAgent diagnostics summary",
    `Generated: ${input.generatedAt.toISOString()}`,
    `App: ${input.app.version}${input.app.build ? ` build ${input.app.build}` : ""}${input.app.channel ? ` (${input.app.channel})` : ""} [${input.host}]`,
    `OS: ${[input.app.os, input.app.osVersion, input.app.arch].filter(Boolean).join(" ") || "unknown"}`,
    `K-brain: ${healthVersion(input.kbrain.health)}`,
    `Protocol: ${input.kbrain.health ? `${input.kbrain.health.protocol.name} ${input.kbrain.health.protocol.major}.${input.kbrain.health.protocol.minor}` : "unknown"}`,
    `Capabilities: ${input.kbrain.health ? Object.keys(input.kbrain.health.capabilities).length : 0}`,
    `Backend: ${input.kbrain.connection.state}${input.kbrain.connection.latencyMs != null ? ` (${Math.round(input.kbrain.connection.latencyMs)} ms)` : ""}${input.kbrain.connection.error ? ` - ${input.kbrain.connection.error}` : ""}`,
  ];
  if (settings) {
    const providers = settings.customProviders
      .map((provider) => `${provider.type}:${provider.models.length}`)
      .join(", ");
    const selected = selectedProviderFacts(settings);
    const proxy = proxySnapshot(input);
    lines.push(
      `Providers: ${settings.customProviders.length}${providers ? ` (${providers})` : ""}`,
    );
    if (selected) {
      lines.push(
        `Default model: ${selected.model} (provider ${selected.providerId})`,
        `Provider: type=${selected.type} endpoint=${selected.endpoint || "unknown"} address=${selected.addressClass} useSystemProxy=${selected.useSystemProxy}`,
      );
    } else {
      lines.push(
        `Default model: ${settings.selectedModel ? "set (provider not found)" : "not set"}`,
      );
    }
    lines.push(`App proxy: ${proxyLine(proxy)}`);
    if (selected?.useSystemProxy && proxy?.state === "invalid") {
      lines.push(
        "Hint: this provider uses the app proxy and the app proxy configuration is invalid, so its requests fail.",
      );
    } else if (
      selected?.useSystemProxy &&
      selected.addressClass === "private" &&
      proxy?.state !== "disabled"
    ) {
      lines.push(
        "Hint: requests to this LAN address are routed through the app proxy (useSystemProxy is on for this provider); a proxy usually cannot reach LAN hosts.",
      );
    }
    lines.push(
      `MCP servers enabled: ${settings.mcp.servers.filter((server) => server.enabled).length}/${settings.mcp.servers.length}`,
      `Workspaces: ${settings.system.workspaceProjects.length}`,
      `Safety mode: ${settings.system.commandSafetyMode}`,
    );
  }
  if (input.sessionCount != null) lines.push(`Sessions: ${input.sessionCount}`);
  lines.push(`Recent errors: ${input.recentErrors.length}`);
  for (const { entry, repeats } of selectSummaryErrors(input.recentErrors)) {
    lines.push(
      `  - ${new Date(entry.at).toISOString()} [${entry.source}] ${oneLine(entry.message, SUMMARY_ERROR_CHARS)}${repeats > 1 ? ` (x${repeats})` : ""}`,
    );
  }
  const probes = (input.probeResults ?? []).slice(-SUMMARY_PROBE_ENTRIES);
  if (probes.length > 0) {
    lines.push(`Connection probes: ${input.probeResults?.length ?? probes.length}`);
    for (const entry of probes) lines.push(probeSummaryLine(entry));
  }
  lines.push(`Bundle files: ${fileCount}`, `Redactions: ${totalRedactions(redactions)}`);
  return lines.join("\n");
}

/** Assembles the redacted file list, the redaction tally and a plain-text summary. */
export function buildDiagnosticsBundle(input: DiagnosticsInput): DiagnosticsBundle {
  const redactions = emptyRedactionCounts();
  const options = { counts: redactions, homeDirs: input.homeDirs };
  const files: DiagnosticsFile[] = [];
  const addText = (path: string, text: string) => {
    const content = redactText(text, options);
    files.push({ path, content, bytes: byteLength(content) });
  };
  const addJson = (path: string, value: unknown) => {
    const content = `${JSON.stringify(redactJson(value, options), null, 2)}\n`;
    files.push({ path, content, bytes: byteLength(content) });
  };

  addJson("app.json", {
    host: input.host,
    version: input.app.version,
    build: input.app.build ?? null,
    channel: input.app.channel ?? null,
    os: input.app.os ?? null,
    osVersion: input.app.osVersion ?? null,
    arch: input.app.arch ?? null,
    userAgent: input.app.userAgent ?? null,
    locale: input.app.locale ?? null,
    dataRoot: input.dataRoot ?? null,
    generatedAt: input.generatedAt.toISOString(),
  });
  addJson("kbrain/health.json", healthSnapshot(input.kbrain.health, input.kbrain.healthError));
  addJson("kbrain/connection.json", {
    ...input.kbrain.connection,
    endpoint: input.kbrain.connection.endpoint ? urlOrigin(input.kbrain.connection.endpoint) : null,
  });
  if (input.settings) {
    addJson("settings.json", settingsSnapshot(input.settings, proxySnapshot(input)));
    addJson("providers.json", providerSummary(input.settings));
    addJson("mcp.json", {
      servers: mcpSummary(input.settings),
      skills: {
        enabled: input.settings.skills.enabled,
        selected: input.settings.skills.selected.length,
        packs: input.settings.skills.packs ?? {},
      },
    });
    addJson("workspaces.json", workspaceSummary(input.settings, input.sessionCount));
  }
  const probeStems = new Set<string>();
  for (const entry of input.probeResults ?? []) {
    addJson(`providers/${probeFileStem(entry.providerId, probeStems)}-probe.json`, {
      recordedAt: new Date(entry.at).toISOString(),
      ...entry.result,
    });
  }
  addJson(
    "errors.json",
    input.recentErrors
      .slice(-DIAGNOSTICS_MAX_LOG_ENTRIES)
      .map((entry) => exportEntry(entry, redactions)),
  );

  let remaining = DIAGNOSTICS_LOG_BUDGET_BYTES;
  const appLog = tailText(
    formatEntries(
      input.appLog
        .slice(-DIAGNOSTICS_MAX_LOG_ENTRIES)
        .map((entry) => exportEntry(entry, redactions)),
      DIAGNOSTICS_MAX_LOG_ENTRIES,
    ),
    Math.min(remaining, 512 * 1024),
  );
  if (appLog.text) {
    addText("logs/app.log", appLog.text);
    remaining -= byteLength(appLog.text);
  }
  const logIndex: Array<{
    name: string;
    includedBytes: number;
    originalBytes: number;
    truncated: boolean;
  }> = [];
  for (const file of input.logFiles) {
    if (remaining <= 0) break;
    const name = file.name.replace(/[^A-Za-z0-9._-]/g, "_");
    const tail = tailText(file.content, remaining);
    if (!tail.text) continue;
    addText(`logs/${name}`, tail.text);
    remaining -= byteLength(tail.text);
    logIndex.push({
      name,
      includedBytes: byteLength(tail.text),
      originalBytes: file.originalBytes,
      truncated: file.truncated || tail.truncated,
    });
  }
  if (logIndex.length > 0) addJson("logs/index.json", logIndex);

  // The summary is built from already-allowlisted fields and redacted again.
  const summaryCounts = emptyRedactionCounts();
  const summary = redactText(buildSummary(input, redactions, files.length + 2), {
    homeDirs: input.homeDirs,
    counts: summaryCounts,
  });
  files.unshift({ path: "summary.txt", content: `${summary}\n`, bytes: byteLength(summary) + 1 });
  const readme = [
    "LiveAgent diagnostics bundle",
    "",
    "Generated for bug reports. It contains version information, backend health,",
    "settings structure, provider endpoints and model names, the app proxy status,",
    "connection test results, enabled MCP servers, workspace counts, recent errors",
    "(including failed chat requests) and bounded log tails.",
    "",
    "Not included: API keys, tokens, cookies, auth headers, passwords, proxy",
    "credentials, SSH keys or host credentials, conversation messages, prompts and",
    "file contents.",
    "Home directories are written as ~ and emails are removed.",
    "",
  ].join("\n");
  files.unshift({ path: "README.txt", content: readme, bytes: byteLength(readme) });
  return { fileName: diagnosticsFileName(input.generatedAt), files, redactions, summary };
}

/** Writes the bundle into a zip archive (used by hosts without a native writer). */
export async function createDiagnosticsZip(
  bundle: Pick<DiagnosticsBundle, "files">,
): Promise<Uint8Array> {
  const { default: JSZip } = await import("jszip");
  const zip = new JSZip();
  for (const file of bundle.files) zip.file(file.path, file.content);
  return await zip.generateAsync({ type: "uint8array", compression: "DEFLATE" });
}

/** Characters of one file the export dialog renders; the saved file is never clipped. */
export const DIAGNOSTICS_PREVIEW_MAX_CHARS = 64 * 1024;

export type DiagnosticsFilePreview = {
  text: string;
  /** Which part is shown when the file is longer than the preview limit. */
  clipped: "none" | "head" | "tail";
};

/**
 * What the dialog shows for one file. Logs are read from the end, where the
 * failure being reported is; everything else from the start. The cut lands on
 * a line boundary when there is one nearby.
 */
export function diagnosticsFilePreview(
  file: Pick<DiagnosticsFile, "path" | "content">,
  maxChars: number = DIAGNOSTICS_PREVIEW_MAX_CHARS,
): DiagnosticsFilePreview {
  const { content } = file;
  if (content.length <= maxChars) return { text: content, clipped: "none" };
  if (file.path.startsWith("logs/") && !file.path.endsWith(".json")) {
    const tail = content.slice(content.length - maxChars);
    const newline = tail.indexOf("\n");
    return {
      text: newline >= 0 && newline < tail.length - 1 ? tail.slice(newline + 1) : tail,
      clipped: "tail",
    };
  }
  const head = content.slice(0, maxChars);
  const newline = head.lastIndexOf("\n");
  return { text: newline > 0 ? head.slice(0, newline + 1) : head, clipped: "head" };
}

export type ClipboardWriter = { writeText(text: string): Promise<void> };

/** Copies the redacted summary. The clipboard is injected so tests never reach a real one. */
export async function copyDiagnosticsSummary(
  bundle: Pick<DiagnosticsBundle, "summary">,
  clipboard: ClipboardWriter | undefined = globalThis.navigator?.clipboard,
): Promise<boolean> {
  if (!clipboard) return false;
  await clipboard.writeText(bundle.summary);
  return true;
}

/** Facts a host gathers about itself; settings and captured errors come from the shared app. */
export type HostDiagnosticsFacts = Pick<
  DiagnosticsInput,
  "host" | "app" | "kbrain" | "sessionCount" | "logFiles" | "homeDirs" | "dataRoot" | "proxy"
>;

export type DiagnosticsSaveResult =
  | { status: "saved"; location?: string }
  | { status: "cancelled" };

/** Browser download of the zip (WebUI, and the desktop UI when it runs in a plain browser). */
export async function downloadDiagnosticsZip(
  bundle: Pick<DiagnosticsBundle, "files" | "fileName">,
  doc: Document = document,
): Promise<DiagnosticsSaveResult> {
  const bytes = await createDiagnosticsZip(bundle);
  const blob = new Blob([bytes as BlobPart], { type: "application/zip" });
  const url = URL.createObjectURL(blob);
  try {
    const anchor = doc.createElement("a");
    anchor.href = url;
    anchor.download = bundle.fileName;
    anchor.rel = "noopener";
    anchor.style.display = "none";
    doc.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    // Give the browser a moment to start the download before the URL goes away.
    setTimeout(() => URL.revokeObjectURL(url), 30_000);
  }
  return { status: "saved" };
}

export { requestDiagnosticsExport, subscribeDiagnosticsExportRequests } from "./exportRequests";
