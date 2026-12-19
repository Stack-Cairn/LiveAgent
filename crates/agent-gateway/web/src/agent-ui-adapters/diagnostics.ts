import "@liveagent/ui/i18n/namespaces/settings";
import {
  type DiagnosticsBundle,
  type DiagnosticsLogFile,
  type DiagnosticsSaveResult,
  downloadDiagnosticsZip,
  type HostDiagnosticsFacts,
} from "@liveagent/ui/lib/diagnostics/bundle";
import { getGatewayWebSocketClient } from "../lib/gatewaySocket";
import { loadToken } from "../lib/storage";

export const DIAGNOSTICS_SAVE_LABEL_KEY: "diagnostics.save" | "diagnostics.download" =
  "diagnostics.download";

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * K-brain's answer to `GET /v1/diagnostics/logs` (`{ files: [...] }`), as log
 * files for the bundle. Entries without a name or text content are dropped.
 */
export function readBackendLogFiles(answer: unknown): DiagnosticsLogFile[] {
  const files = (answer as { files?: unknown } | null)?.files;
  if (!Array.isArray(files)) return [];
  const out: DiagnosticsLogFile[] = [];
  for (const file of files) {
    if (!file || typeof file !== "object") continue;
    const record = file as Record<string, unknown>;
    const name = typeof record.name === "string" ? record.name.trim() : "";
    if (!name || typeof record.content !== "string") continue;
    const originalBytes = record.originalBytes;
    out.push({
      name,
      content: record.content,
      truncated: record.truncated === true,
      originalBytes:
        typeof originalBytes === "number" && Number.isFinite(originalBytes) && originalBytes >= 0
          ? Math.floor(originalBytes)
          : record.content.length,
    });
  }
  return out;
}

/**
 * The backend's log tails, already redacted inside K-brain. An older backend or
 * desktop app, an offline agent or a failed request all leave the bundle
 * without backend logs instead of failing the export.
 */
async function collectBackendLogFiles(
  client: ReturnType<typeof getGatewayWebSocketClient>,
): Promise<DiagnosticsLogFile[]> {
  try {
    const answer = await client.diagnosticsLogs();
    return answer.available ? readBackendLogFiles(answer.logs) : [];
  } catch {
    return [];
  }
}

/**
 * The WebUI reaches K-brain only through the Gateway: it reports the Gateway's
 * view of the connected agent, and asks the backend for its own log tails.
 */
export async function collectHostDiagnostics(): Promise<HostDiagnosticsFacts> {
  const client = getGatewayWebSocketClient(loadToken().trim());
  const started = performance.now();
  const [status, history, logFiles] = await Promise.all([
    client.getStatus().then(
      (value) => ({ ok: true as const, value, latencyMs: performance.now() - started }),
      (error: unknown) => ({ ok: false as const, error: errorText(error) }),
    ),
    client.listHistory(1, 1).catch(() => null),
    collectBackendLogFiles(client),
  ]);
  const agentVersion = status.ok ? status.value.agent_version : undefined;
  return {
    host: "webui",
    app: {
      version: agentVersion ?? "unknown",
      channel: agentVersion?.includes("-") ? "prerelease" : agentVersion ? "stable" : undefined,
      os: globalThis.navigator?.platform,
      userAgent: globalThis.navigator?.userAgent,
      locale: globalThis.navigator?.language,
    },
    kbrain: {
      health: null,
      healthError: "Backend health is not available to the WebUI",
      connection: status.ok
        ? {
            state: status.value.online ? "connected" : "unreachable",
            endpoint: globalThis.location?.origin,
            latencyMs: status.latencyMs,
            ...(status.value.online ? {} : { error: "agent offline" }),
          }
        : { state: "unreachable", endpoint: globalThis.location?.origin, error: status.error },
    },
    sessionCount: history?.total_count ?? null,
    logFiles,
    homeDirs: [],
  };
}

export async function saveDiagnosticsBundle(
  bundle: DiagnosticsBundle,
): Promise<DiagnosticsSaveResult> {
  return downloadDiagnosticsZip(bundle);
}
