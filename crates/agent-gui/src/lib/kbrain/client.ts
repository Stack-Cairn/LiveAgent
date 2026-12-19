import {
  KBRAIN_QUESTION_SELECTED_LABELS_CAPABILITY,
  legacyKBrainQuestionAnswer,
} from "@liveagent/ui/lib/chat/askUserQuestion";
import {
  MCP_ELICITATION_CAPABILITY,
  type McpElicitationAction,
  type McpElicitationContent,
  type McpElicitationSubmitOutcome,
} from "@liveagent/ui/lib/chat/mcpElicitation";
import {
  KBRAIN_AGENT_ROLES_CAPABILITY,
  KBRAIN_CONVERSATION_REFERENCES_CAPABILITY,
} from "@liveagent/ui/lib/chat/mentionReferences";
import { KBRAIN_MODEL_CHILD_SESSIONS_CAPABILITY } from "@liveagent/ui/lib/chat/startSession";
import {
  hasFrozenCapability,
  type KBrainHealth,
  readKBrainHealthResponse,
  runSandboxLacksPathProtection,
  supportsPermissionMode,
  supportsRunSandbox,
} from "@liveagent/ui/lib/kbrain/health";
import { KBRAIN_HTML_PREVIEWS_CAPABILITY } from "@liveagent/ui/lib/plugins/types";
import { createKBrainQueueClient } from "./queueClient";
import { getKBrainRuntimeConnection, resolveKBrainClientOptions } from "./runtimeConnection";
import { createSseRecordSplitter } from "./sseRecords";
import { withoutStartSessionPolicy } from "./toolPolicies";
import { fetchKBrain, KBrainTransportError } from "./transport";
import {
  KBRAIN_CHILD_SESSIONS_CAPABILITY,
  KBRAIN_PROTOCOL_VERSION,
  KBRAIN_SESSION_ROLES_CAPABILITY,
  type KBrainBranchRequest,
  type KBrainClientOptions,
  type KBrainClientToolResult,
  type KBrainCreateSessionRequest,
  type KBrainEditRequest,
  type KBrainEvent,
  type KBrainGoalRequest,
  type KBrainGoalState,
  type KBrainHistoryResponse,
  type KBrainModelRef,
  type KBrainPromptRequest,
  type KBrainProviderSecrets,
  type KBrainQuestionAnswer,
  type KBrainRunAccepted,
  type KBrainRunOptions,
  type KBrainSession,
  type KBrainSessionChanges,
  type KBrainSessionLoop,
  type KBrainSessionPage,
  type KBrainSessionWorkdir,
  type KBrainSettingsDocument,
  type KBrainSettingsUpdate,
  type KBrainSharedProjection,
  type KBrainShareStatus,
  type KBrainSlashCommand,
  type KBrainSubagentList,
  type KBrainSubagentTranscript,
  type KBrainSyncSnapshot,
  type KBrainSyncSnapshotPage,
  type KBrainTextGenerateRequest,
  type KBrainTextGenerateResponse,
  type KBrainUpdateSessionRequest,
} from "./types";

export type KBrainCheckpointTurn = {
  turn_seq: number;
  turn_id: string;
  file_count: number;
  dir_count: number;
  incomplete: boolean;
  first_captured_at: number;
};

export type KBrainCheckpointDiff = {
  turn_seq: number;
  restore_files: number;
  delete_files: number;
  clean_files: number;
  skipped_dirs: number;
  missing_blobs: number;
  unresolvable_files: number;
  capture_errors: number;
  entries: {
    path: string;
    key: string;
    action: string;
    current_hash?: string;
  }[];
};

export type KBrainCheckpointResult = {
  turn_seq: number;
  restored_files: number;
  deleted_files: number;
  clean_files: number;
  skipped_dirs: number;
  capture_errors: number;
  conflicts: string[];
  failed: string[];
  revision?: string;
};

export type KBrainCompactAccepted = {
  version: typeof KBRAIN_PROTOCOL_VERSION;
  conversation_id: string;
  run_id: string;
  accepted_seq: number;
  status: string;
  revision?: string;
};

export type KBrainEventHandlers = {
  onEvent: (event: KBrainEvent) => void;
  onError?: (error: Error) => void;
};

export type KBrainCheckpointExpected = { key: string; current_hash: string };

export type KBrainProviderModelDiscoveryInput = {
  type: string;
  requestFormat?: string;
  baseUrl: string;
  apiKey: string;
  useSystemProxy?: boolean;
  isFullUrl?: boolean;
  modelsUrl?: string;
  providerId?: string;
  customHeaders?: readonly { key: string; value: string }[];
};

export type KBrainProviderModelsResponse = {
  version: string;
  provider: string;
  models: unknown[];
};

/** K-brain's own probe limit is 30 s; the margin covers the local round trip. */
const PROVIDER_PROBE_TIMEOUT_MS = 45_000;

async function hasErrorField(response: Response): Promise<boolean> {
  try {
    const body = (await response.json()) as unknown;
    if (!isRecord(body) || typeof body.error !== "string") return false;
    const text = body.error.trim();
    // An older K-brain answers an unknown route as {"error":"route not found"}.
    return text !== "" && text !== "route not found";
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isFiniteInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value);
}

function isCheckpointTurn(value: unknown): value is KBrainCheckpointTurn {
  return (
    isRecord(value) &&
    isFiniteInteger(value.turn_seq) &&
    typeof value.turn_id === "string" &&
    isFiniteInteger(value.file_count) &&
    isFiniteInteger(value.dir_count) &&
    typeof value.incomplete === "boolean" &&
    typeof value.first_captured_at === "number"
  );
}

function isCheckpointDiff(value: unknown): value is KBrainCheckpointDiff {
  return (
    isRecord(value) &&
    isFiniteInteger(value.turn_seq) &&
    isFiniteInteger(value.restore_files) &&
    isFiniteInteger(value.delete_files) &&
    isFiniteInteger(value.clean_files) &&
    isFiniteInteger(value.skipped_dirs) &&
    isFiniteInteger(value.missing_blobs) &&
    isFiniteInteger(value.unresolvable_files) &&
    isFiniteInteger(value.capture_errors) &&
    Array.isArray(value.entries) &&
    value.entries.every(
      (entry) =>
        isRecord(entry) &&
        typeof entry.path === "string" &&
        typeof entry.key === "string" &&
        typeof entry.action === "string" &&
        (entry.current_hash === undefined || typeof entry.current_hash === "string"),
    )
  );
}

function isCheckpointResult(value: unknown): value is KBrainCheckpointResult {
  return (
    isRecord(value) &&
    isFiniteInteger(value.turn_seq) &&
    isFiniteInteger(value.restored_files) &&
    isFiniteInteger(value.deleted_files) &&
    isFiniteInteger(value.clean_files) &&
    isFiniteInteger(value.skipped_dirs) &&
    isFiniteInteger(value.capture_errors) &&
    Array.isArray(value.conflicts) &&
    value.conflicts.every((item) => typeof item === "string") &&
    Array.isArray(value.failed) &&
    value.failed.every((item) => typeof item === "string") &&
    (value.revision === undefined || typeof value.revision === "string")
  );
}

async function readError(response: Response) {
  const body = await response.text();
  let message = body.trim();
  // A failed model discovery also says why (errorCode, upstreamStatus,
  // upstreamMessage); keep those for the provider editor to explain.
  let reason: Record<string, string | number> = {};
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    message = stringField(parsed.error) || stringField(parsed.message) || message;
    reason = discoveryFailureReason(parsed);
    // Coded errors may say why in a short machine-readable reason (history import conflicts).
    const why = stringField(parsed.reason).trim();
    if (reason.errorCode && why) reason.reason = why;
  } catch {
    // Keep the original response body for non-JSON server errors.
  }
  const error = new Error(message || `K-brain request failed (${response.status})`);
  const retryAfter = response.headers.get("Retry-After");
  const seconds = retryAfter === null ? NaN : Number(retryAfter);
  const retryAfterMs = Number.isFinite(seconds)
    ? Math.max(0, seconds * 1000)
    : Math.max(0, Date.parse(retryAfter ?? "") - Date.now());
  Object.assign(error, {
    status: response.status,
    ...(Number.isFinite(retryAfterMs) ? { retryAfterMs } : {}),
    ...reason,
  });
  return error;
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function discoveryFailureReason(body: Record<string, unknown>): Record<string, string | number> {
  const errorCode = stringField(body.errorCode).trim();
  if (!errorCode) return {};
  const status = body.upstreamStatus;
  const upstreamMessage = stringField(body.upstreamMessage).trim();
  return {
    errorCode,
    ...(typeof status === "number" && Number.isInteger(status) && status > 0
      ? { upstreamStatus: status }
      : {}),
    ...(upstreamMessage ? { upstreamMessage } : {}),
  };
}

export type RoleDraftPost = {
  scope: string;
  sessionId: string;
  clientRequestId: string;
  endpoint: "runs" | "goal";
  body: string;
};

export type PersistRoleDraftPost = (post: RoleDraftPost) => Promise<void>;

export function isDefinitiveRoleDraftRefusal(error: unknown) {
  const status = (error as { status?: number } | null)?.status;
  return (
    status === 400 ||
    status === 422 ||
    (status === 409 && (error as Error).message === "session already has a running turn")
  );
}

function roleDraftBackendScope(baseUrl: string | undefined) {
  const connection = getKBrainRuntimeConnection();
  return connection?.managedLocal && connection.storageId && connection.baseUrl === baseUrl
    ? `managed:${connection.storageId}`
    : (baseUrl ?? "");
}

export function roleDraftConnection(post: RoleDraftPost, inputOptions: KBrainClientOptions = {}) {
  const options = resolveKBrainClientOptions(inputOptions);
  if (!post.scope || post.scope !== roleDraftBackendScope(options.baseUrl)) {
    throw new Error("Waiting for the original role draft backend");
  }
  return options;
}

export function createKBrainClient(
  options: KBrainClientOptions = {},
  persistRoleDraftPost?: PersistRoleDraftPost,
) {
  const inputOptions = persistRoleDraftPost ? resolveKBrainClientOptions(options) : options;
  async function request<T>(
    path: string,
    init: RequestInit = {},
    runAcknowledgement = false,
    options = inputOptions,
  ): Promise<T> {
    const response = await fetchKBrain(path, init, options);
    if (!response.ok) throw await readError(response);
    try {
      return (await response.json()) as T;
    } catch (error) {
      // A successful run submission with an unreadable body has an unknown
      // outcome. Recover its identity even if the truncated body ends cleanly.
      if (!runAcknowledgement) throw error;
      if (init.signal?.aborted) throw init.signal.reason;
      throw new KBrainTransportError(error);
    }
  }

  async function postRunRequest<T>(
    sessionId: string,
    clientRequestId: string,
    endpoint: RoleDraftPost["endpoint"],
    body: string,
    signal?: AbortSignal,
  ) {
    const path = `/v1/sessions/${encodeURIComponent(sessionId)}/${endpoint}`;
    const options = persistRoleDraftPost ? resolveKBrainClientOptions(inputOptions) : inputOptions;
    if (persistRoleDraftPost) {
      await persistRoleDraftPost({
        scope: roleDraftBackendScope(options.baseUrl),
        sessionId,
        clientRequestId,
        endpoint,
        body,
      });
    }
    return request<T>(path, { method: "POST", body, signal }, true, options);
  }

  async function reconcileRoleDraftPost(
    post: RoleDraftPost,
    verifyLease: () => Promise<void>,
    signal?: AbortSignal,
  ): Promise<KBrainRunAccepted> {
    const options = roleDraftConnection(post, inputOptions);
    // Pin both requests even if the configured connection changes during the lookup.
    const existing = await createKBrainClient(options).lookupRun(
      post.sessionId,
      post.clientRequestId,
      signal,
    );
    if (existing) return validateRunAcceptance(post.sessionId, existing);
    await verifyLease();
    const path = `/v1/sessions/${encodeURIComponent(post.sessionId)}/${post.endpoint}`;
    const init = { method: "POST", body: post.body, signal };
    try {
      const receipt =
        post.endpoint === "goal"
          ? (await request<KBrainGoalState>(path, init, true, options)).run
          : await request<KBrainRunAccepted>(path, init, true, options);
      if (!receipt) throw new Error("Missing role draft receipt");
      return validateRunAcceptance(post.sessionId, receipt);
    } catch (error) {
      // Only the response to the exact POST can refuse the draft.
      if (isDefinitiveRoleDraftRefusal(error))
        throw Object.assign(error as Error, { roleDraftRefused: true });
      throw error;
    }
  }

  async function requestMemory<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
    return request<T>("/v1/memory/manage", {
      method: "POST",
      body: JSON.stringify({ command, args }),
    });
  }

  /** Generic workspace filesystem resource (`/v1/fs`, e.g. action "list"). */
  async function filesystem<T>(input: Record<string, unknown>): Promise<T> {
    return request<T>("/v1/fs", { method: "POST", body: JSON.stringify(input) });
  }

  async function searchHistory<T>(args: Record<string, unknown> = {}): Promise<T> {
    return request<T>("/v1/history/search", {
      method: "POST",
      body: JSON.stringify(args),
    });
  }

  async function createSession(input: KBrainCreateSessionRequest): Promise<KBrainSession> {
    let body = input;
    // Older backends reject the parent fields; without the capability the session is top level.
    if (input.parent_session_id || input.origin) {
      const health = await readRunCapabilities();
      if (!(health && hasFrozenCapability(health, KBRAIN_CHILD_SESSIONS_CAPABILITY))) {
        const { parent_session_id: _parent, origin: _origin, ...rest } = input;
        body = rest;
      }
    }
    // Older backends reject role_id; without session_roles the session has no role.
    if (body.role_id) {
      const health = await readRunCapabilities();
      if (!(health && hasFrozenCapability(health, KBRAIN_SESSION_ROLES_CAPABILITY))) {
        const { role_id: _role, ...rest } = body;
        body = rest;
      }
    }
    return request<KBrainSession>("/v1/sessions", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async function importLegacyHistory(input: unknown, signal?: AbortSignal) {
    const result = await request<{
      source_id: string;
      backend_id: string;
      status: "imported" | "already_imported";
      checkpoint: "available" | "partial" | "not_found" | "unresolved";
      checkpoint_reason?: string;
      fingerprint: string;
      /** A backend with history_import_prefix_update extended an earlier import in place. */
      updated?: boolean;
    }>("/v1/migrations/liveagent-history", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    });
    if (
      !result ||
      typeof result.source_id !== "string" ||
      !result.source_id.trim() ||
      typeof result.backend_id !== "string" ||
      !result.backend_id.trim() ||
      (result.status !== "imported" && result.status !== "already_imported") ||
      !["available", "partial", "not_found", "unresolved"].includes(result.checkpoint) ||
      (result.checkpoint_reason !== undefined && typeof result.checkpoint_reason !== "string") ||
      (result.updated !== undefined && typeof result.updated !== "boolean") ||
      typeof result.fingerprint !== "string" ||
      !result.fingerprint.trim()
    ) {
      throw new Error("Malformed K-brain history import response");
    }
    return result;
  }

  async function listSessions(
    params: {
      page?: number;
      pageSize?: number;
      cwd?: string;
      cwdEmpty?: boolean;
      shared?: boolean;
      pinned?: boolean;
      /** Archive filter (capability `session_archive`); omitted means exclude. */
      archived?: "exclude" | "include" | "only";
    } = {},
  ): Promise<KBrainSessionPage> {
    const query = new URLSearchParams();
    query.set("page", String(Math.max(1, params.page ?? 1)));
    query.set("page_size", String(Math.max(1, params.pageSize ?? 50)));
    if (params.cwd !== undefined) query.set("cwd", params.cwd);
    if (params.cwdEmpty !== undefined) query.set("cwd_empty", String(params.cwdEmpty));
    if (params.shared !== undefined) query.set("shared", String(params.shared));
    if (params.pinned !== undefined) query.set("pinned", String(params.pinned));
    if (params.archived !== undefined) query.set("archived", params.archived);
    const result = await request<KBrainSessionPage | KBrainSession[]>(`/v1/sessions?${query}`);
    return Array.isArray(result)
      ? { sessions: result, total_count: result.length }
      : {
          sessions: result.sessions ?? [],
          total_count: result.total_count ?? result.sessions?.length ?? 0,
          version: result.version,
          epoch: result.epoch,
          revision: result.revision,
        };
  }

  function createSessionSnapshot(signal?: AbortSignal): Promise<KBrainSyncSnapshot> {
    return request("/v1/sessions/snapshots", { method: "POST", body: "{}", signal });
  }

  function getSessionSnapshot(
    id: string,
    offset: number,
    signal?: AbortSignal,
  ): Promise<KBrainSyncSnapshotPage> {
    return request(`/v1/sessions/snapshots/${encodeURIComponent(id)}?offset=${offset}&limit=500`, {
      signal,
    });
  }

  async function releaseSessionSnapshot(id: string): Promise<void> {
    const response = await fetchKBrain(
      `/v1/sessions/snapshots/${encodeURIComponent(id)}`,
      {
        method: "DELETE",
        signal: AbortSignal.timeout(5_000),
      },
      inputOptions,
    );
    if (!response.ok) throw await readError(response);
    await response.body?.cancel();
  }

  function getSessionChanges(
    params: { epoch: string; since: string; wait: number; rescan?: boolean },
    signal?: AbortSignal,
  ): Promise<KBrainSessionChanges> {
    const query = new URLSearchParams({
      epoch: params.epoch,
      since: params.since,
      wait: String(params.wait),
      rescan: params.rescan ? "1" : "0",
    });
    return request(`/v1/sessions/changes?${query}`, { signal });
  }

  function getSessionWorkdirs(signal?: AbortSignal): Promise<{ workdirs: KBrainSessionWorkdir[] }> {
    return request("/v1/sessions/workdirs", { signal });
  }

  async function listModels(): Promise<KBrainModelRef[]> {
    const result = await request<{ models?: KBrainModelRef[] } | KBrainModelRef[]>("/v1/models", {
      // The catalog changes immediately after provider/model imports. Request cache
      // mode avoids stale WebView entries without adding a CORS-preflight header.
      cache: "no-store",
    });
    return Array.isArray(result) ? result : (result.models ?? []);
  }

  async function discoverProviderModels(
    providerId: string | undefined,
    input: unknown,
  ): Promise<unknown> {
    const id = providerId?.trim() || "draft";
    return request<unknown>(`/v1/settings/providers/${encodeURIComponent(id)}/models`, {
      method: "POST",
      // Provider IDs can share the same proxy path (for example multiple /v1
      // OpenAI-compatible endpoints). Never let WebView HTTP caching reuse a
      // model list from another upstream.
      // cache:"no-store" is a fetch option and adds no request header. Do not add a
      // Cache-Control header: K-brain's CORS preflight only allows Authorization,
      // Content-Type and Accept, so the WebView would block the request entirely.
      cache: "no-store",
      body: JSON.stringify(input),
    });
  }

  /**
   * Connectivity probe of a provider draft (`provider_probe`): same body as model
   * discovery plus an optional `model`. The backend bounds the probe at 30 s and
   * reports failures inside `steps` of a 200 answer, so the client waits a little
   * longer than that instead of indefinitely.
   */
  async function probeProvider(providerId: string | undefined, input: unknown): Promise<unknown> {
    const id = providerId?.trim() || "draft";
    const response = await fetchKBrain(
      `/v1/settings/providers/${encodeURIComponent(id)}/probe`,
      {
        method: "POST",
        // As for discovery: a fetch option, never a Cache-Control header (CORS preflight).
        cache: "no-store",
        body: JSON.stringify(input),
        signal: AbortSignal.timeout(PROVIDER_PROBE_TIMEOUT_MS),
      },
      inputOptions,
    );
    if (response.ok) return response.json();
    // A 404 with no error text, or with the router's "route not found", comes
    // from a backend that has no probe route. Other 404s (e.g. "provider not
    // found") are real answers and go through readError.
    if (response.status === 404 && !(await hasErrorField(response.clone()))) {
      await response.body?.cancel();
      throw Object.assign(new Error("K-brain backend does not support the provider probe"), {
        status: 404,
        // PROVIDER_PROBE_UNSUPPORTED_CODE of lib/providers/providerProbe; not imported
        // here so the client does not load the settings messages with it.
        code: "provider_probe_unsupported",
      });
    }
    throw await readError(response);
  }

  /** Explicit opt-in read of stored credentials; the settings document always redacts them. */
  async function revealProviderSecrets(providerId: string): Promise<KBrainProviderSecrets> {
    return request<KBrainProviderSecrets>(
      `/v1/settings/providers/${encodeURIComponent(providerId)}/secrets`,
      { method: "POST", body: JSON.stringify({ confirm: true }) },
    );
  }

  async function getSettings(): Promise<KBrainSettingsDocument> {
    return request<KBrainSettingsDocument>("/v1/settings");
  }

  async function updateSettings(input: KBrainSettingsUpdate): Promise<KBrainSettingsDocument> {
    return request<KBrainSettingsDocument>("/v1/settings", {
      method: "PUT",
      body: JSON.stringify(input),
    });
  }

  async function getMcpSettings(): Promise<unknown> {
    return request<unknown>("/v1/mcp");
  }

  async function updateMcpSettings(input: unknown): Promise<unknown> {
    return request<unknown>("/v1/mcp", {
      method: "PUT",
      body: JSON.stringify(input),
    });
  }

  /** Re-reads K-brain's saved MCP settings and restarts every server (POST /v1/mcp/reload). */
  async function reloadMcp(): Promise<unknown> {
    return request<unknown>("/v1/mcp/reload", { method: "POST" });
  }

  async function discoverMcpTools(
    input: {
      cwd?: string;
      server_ids?: string[];
      /** Only for backends with `mcp_tool_visibility`; the default is "model". */
      audience?: "model" | "app";
    } = {},
  ): Promise<unknown> {
    const query = new URLSearchParams();
    if (input.cwd) query.set("cwd", input.cwd);
    if (input.server_ids?.length) query.set("server_ids", input.server_ids.join(","));
    if (input.audience) query.set("audience", input.audience);
    return request<unknown>(`/v1/mcp/tools?${query}`);
  }

  async function searchMcpTools(input: {
    query: string;
    cwd?: string;
    server_ids?: string[];
    max_results?: number;
  }): Promise<unknown> {
    return request<unknown>("/v1/mcp/search", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async function callMcpTool(input: {
    name: string;
    arguments?: unknown;
    cwd?: string;
  }): Promise<unknown> {
    return request<unknown>("/v1/mcp/tools/call", {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async function getHealth(signal?: AbortSignal): Promise<KBrainHealth> {
    const response = await fetchKBrain("/v1/health", { signal }, inputOptions);
    if (!response.ok) throw await readError(response);
    return readKBrainHealthResponse(response);
  }

  async function getCapabilities(signal?: AbortSignal): Promise<Record<string, unknown>> {
    return (await getHealth(signal)).capabilities;
  }

  /** Ids among `ids` that K-brain can load, answered from file metadata (`session_exists`). */
  async function sessionsExist(ids: readonly string[], signal?: AbortSignal): Promise<Set<string>> {
    const result = await request<{ existing?: unknown }>("/v1/sessions/exists", {
      method: "POST",
      body: JSON.stringify({ ids }),
      signal,
    });
    if (!Array.isArray(result?.existing) || result.existing.some((id) => typeof id !== "string")) {
      throw new Error("Malformed K-brain session existence response");
    }
    return new Set(result.existing as string[]);
  }

  async function getSession(conversationId: string, signal?: AbortSignal): Promise<KBrainSession> {
    return request<KBrainSession>(`/v1/sessions/${encodeURIComponent(conversationId)}`, { signal });
  }

  async function getHistory(
    conversationId: string,
    params: {
      maxMessages: number;
      beforeOffset?: number;
      expectedRevision?: string;
      includeActive?: boolean;
    },
  ): Promise<KBrainHistoryResponse> {
    const query = new URLSearchParams({
      max_messages: String(params.maxMessages),
    });
    if (params.beforeOffset !== undefined) query.set("before_offset", String(params.beforeOffset));
    if (params.expectedRevision !== undefined)
      query.set("expected_revision", params.expectedRevision);
    if (params.includeActive !== undefined)
      query.set("include_active", String(params.includeActive));
    return request<KBrainHistoryResponse>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/history?${query}`,
    );
  }

  async function branchSession(
    conversationId: string,
    input: KBrainBranchRequest,
  ): Promise<KBrainSession> {
    return request<KBrainSession>(`/v1/sessions/${encodeURIComponent(conversationId)}/branch`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async function editSession(
    conversationId: string,
    input: KBrainEditRequest,
  ): Promise<KBrainSession> {
    return request<KBrainSession>(`/v1/sessions/${encodeURIComponent(conversationId)}/edit`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async function listCheckpoints(conversationId: string): Promise<KBrainCheckpointTurn[]> {
    const result = await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/checkpoints`,
    );
    if (!Array.isArray(result) || !result.every(isCheckpointTurn)) {
      throw new Error("Malformed K-brain checkpoint list response");
    }
    return result;
  }

  async function checkpointPreview(
    conversationId: string,
    turnSeq: number,
    authorizedRoots: string[],
  ): Promise<KBrainCheckpointDiff> {
    const result = await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/checkpoints/${turnSeq}/preview`,
      {
        method: "POST",
        body: JSON.stringify({ authorized_roots: authorizedRoots }),
      },
    );
    if (!isCheckpointDiff(result)) throw new Error("Malformed K-brain checkpoint preview response");
    return result;
  }

  async function checkpointRewind(
    conversationId: string,
    turnSeq: number,
    authorizedRoots: string[],
    expected: { key: string; currentHash: string }[],
  ): Promise<KBrainCheckpointResult> {
    const result = await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/checkpoints/${turnSeq}/rewind`,
      {
        method: "POST",
        body: JSON.stringify({
          authorized_roots: authorizedRoots,
          expected: expected.map((entry) => ({
            key: entry.key,
            current_hash: entry.currentHash,
          })),
        }),
      },
    );
    if (!isCheckpointResult(result))
      throw new Error("Malformed K-brain checkpoint rewind response");
    return result;
  }

  async function deleteSession(
    conversationId: string,
  ): Promise<{ ok: boolean; sync_epoch?: string; sync_revision?: string }> {
    return request(`/v1/sessions/${encodeURIComponent(conversationId)}`, {
      method: "DELETE",
      signal: AbortSignal.timeout(45_000),
    });
  }

  async function getShare(conversationId: string): Promise<KBrainShareStatus> {
    return request<KBrainShareStatus>(`/v1/sessions/${encodeURIComponent(conversationId)}/share`);
  }

  async function setShare(
    conversationId: string,
    input: { enabled: boolean; redact_tool_content?: boolean },
  ): Promise<KBrainShareStatus> {
    return request<KBrainShareStatus>(`/v1/sessions/${encodeURIComponent(conversationId)}/share`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async function resolveShareToken(token: string): Promise<KBrainSharedProjection> {
    return request<KBrainSharedProjection>(`/v1/shares/${encodeURIComponent(token)}`);
  }

  async function updateSession(
    conversationId: string,
    input: KBrainUpdateSessionRequest,
  ): Promise<KBrainSession> {
    return request<KBrainSession>(`/v1/sessions/${encodeURIComponent(conversationId)}`, {
      method: "PATCH",
      body: JSON.stringify(input),
      signal: AbortSignal.timeout(45_000),
    });
  }

  async function generateText(
    input: KBrainTextGenerateRequest,
    signal?: AbortSignal,
  ): Promise<KBrainTextGenerateResponse> {
    const result = await request<KBrainTextGenerateResponse>("/v1/text/generate", {
      method: "POST",
      body: JSON.stringify(input),
      signal,
    });
    if (result.version !== KBRAIN_PROTOCOL_VERSION || typeof result.text !== "string") {
      throw new Error("Malformed K-brain text-generation response");
    }
    if (
      result.model?.provider !== input.model.provider ||
      result.model?.model !== input.model.model
    ) {
      throw new Error("K-brain text-generation model identity mismatch");
    }
    return result;
  }

  async function compactSession(
    conversationId: string,
    input: { client_request_id?: string; expected_revision: string },
  ): Promise<KBrainCompactAccepted> {
    if (!input.expected_revision?.trim()) {
      throw new Error("expected_revision is required for compaction");
    }
    const clientRequestId = input.client_request_id?.trim() || crypto.randomUUID();
    const result = await request<KBrainCompactAccepted>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/compact`,
      {
        method: "POST",
        body: JSON.stringify({
          conversation_id: conversationId,
          client_request_id: clientRequestId,
          ...(input.expected_revision ? { expected_revision: input.expected_revision } : {}),
        }),
      },
    );
    if (
      result.version !== KBRAIN_PROTOCOL_VERSION ||
      result.conversation_id !== conversationId ||
      !result.run_id ||
      !Number.isSafeInteger(result.accepted_seq)
    ) {
      throw new Error("Malformed K-brain compaction acceptance");
    }
    return result;
  }

  // Run capabilities come from one shared /v1/health read: older backends reject unknown run
  // options, so ai_review_per_run (review_scope "per_run": the permission mode alone decides
  // AI review) and mcp_elicitation (relay MCP form elicitations) are only sent when advertised.
  // A failed read resolves null and is not cached. The shared read takes no caller's signal;
  // each caller still stops waiting as soon as it aborts.
  let capabilityHealth: Promise<KBrainHealth | null> | null = null;
  function readRunCapabilities(signal?: AbortSignal): Promise<KBrainHealth | null> {
    if (!capabilityHealth) {
      const read: Promise<KBrainHealth | null> = getHealth().then(
        (health) => health,
        () => {
          if (capabilityHealth === read) capabilityHealth = null;
          return null;
        },
      );
      capabilityHealth = read;
    }
    const pending = capabilityHealth;
    if (!signal) return pending;
    signal.throwIfAborted();
    return new Promise((resolve, reject) => {
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      void pending.then((value) => {
        signal.removeEventListener("abort", onAbort);
        resolve(value);
      });
    });
  }

  async function supportsMcpElicitation(signal?: AbortSignal): Promise<boolean> {
    const health = await readRunCapabilities(signal);
    return health ? hasFrozenCapability(health, MCP_ELICITATION_CAPABILITY) : false;
  }

  /**
   * Run options with review_scope "per_run" when the backend reviews per permission mode, and
   * without mcp_elicitation when the backend cannot relay form elicitations, without
   * html_previews when it cannot save previews, and without referenced_conversations when it
   * cannot read referenced conversations, without child_sessions/child_session_limit and the
   * StartSession tool policy when it cannot start child sessions itself, and without
   * agent_roles/referenced_roles when it cannot open child sessions with a role.
   */
  async function scopedRunOptions<T extends KBrainRunOptions | undefined>(
    options: T,
    signal?: AbortSignal,
  ): Promise<T> {
    if (!options) return options;
    const health = await readRunCapabilities(signal);
    let scoped: KBrainRunOptions = options;
    if (health && hasFrozenCapability(health, "ai_review_per_run")) {
      scoped = { ...scoped, review_scope: "per_run" as const };
    }
    if (
      scoped.mcp_elicitation &&
      !(health && hasFrozenCapability(health, MCP_ELICITATION_CAPABILITY))
    ) {
      const { mcp_elicitation: _unsupported, ...rest } = scoped;
      scoped = rest;
    }
    if (
      scoped.html_previews &&
      !(health && hasFrozenCapability(health, KBRAIN_HTML_PREVIEWS_CAPABILITY))
    ) {
      const { html_previews: _unsupported, ...rest } = scoped;
      scoped = rest;
    }
    if (
      scoped.referenced_conversations &&
      !(health && hasFrozenCapability(health, KBRAIN_CONVERSATION_REFERENCES_CAPABILITY))
    ) {
      const { referenced_conversations: _unsupported, ...rest } = scoped;
      scoped = rest;
    }
    if (!(health && hasFrozenCapability(health, KBRAIN_MODEL_CHILD_SESSIONS_CAPABILITY))) {
      const { child_sessions: _off, child_session_limit: _limit, ...rest } = scoped;
      scoped = withoutStartSessionPolicy(rest);
    }
    // Older backends refuse both fields (400): without agent_roles the message names no role.
    if (!(health && hasFrozenCapability(health, KBRAIN_AGENT_ROLES_CAPABILITY))) {
      const { agent_roles: _declared, referenced_roles: _named, ...rest } = scoped;
      scoped = rest;
    }
    return scoped as T;
  }

  async function startRun(
    input: KBrainPromptRequest,
    signal?: AbortSignal,
  ): Promise<KBrainRunAccepted> {
    signal?.throwIfAborted();
    const mode = input.options?.permission_mode;
    if (mode === "always" || mode === "auto_edit" || mode === "auto_review") {
      const health = await getHealth(signal);
      capabilityHealth ??= Promise.resolve(health);
      if (!supportsPermissionMode(health, mode)) {
        throw new Error(
          `K-brain does not support permission mode ${mode}; update the backend before using this mode.`,
        );
      }
    }
    const sandbox = input.options?.sandbox;
    if (sandbox) {
      const health = await getHealth(signal);
      if (!supportsRunSandbox(health, sandbox)) {
        // Never drop the field and run the commands unconfined.
        throw new Error(
          runSandboxLacksPathProtection(health.capabilities.run_sandbox)
            ? "K-brain cannot sandbox commands on this machine: its sandbox cannot keep protected paths (.liveagent, .git/hooks) read-only; install bubblewrap or allow unprivileged user namespaces, or choose another execution mode."
            : sandbox.network
              ? "K-brain cannot sandbox commands on this machine; choose another execution mode or update the backend."
              : "K-brain cannot run an offline sandbox on this machine; choose another execution mode or update the backend.",
        );
      }
    }
    const body = { ...input, options: await scopedRunOptions(input.options, signal) };
    let accepted: KBrainRunAccepted;
    try {
      accepted = await postRunRequest<KBrainRunAccepted>(
        input.conversation_id,
        input.client_request_id,
        "runs",
        JSON.stringify(body),
        signal,
      );
    } catch (error) {
      return recoverRunAcceptance(error, input.conversation_id, input.client_request_id, signal);
    }
    return validateRunAcceptance(input.conversation_id, accepted);
  }

  async function recoverRunAcceptance(
    error: unknown,
    conversationId: string,
    clientRequestId: string,
    signal?: AbortSignal,
  ): Promise<KBrainRunAccepted> {
    if (
      (!(error instanceof KBrainTransportError) && !signal?.aborted) ||
      !clientRequestId?.trim()
    ) {
      throw error;
    }
    // Stop still needs the receipt to cancel already-accepted work. Never
    // replay the POST and never bind this bounded lookup to the user signal.
    const accepted = await lookupRun(
      conversationId,
      clientRequestId,
      AbortSignal.timeout(5_000),
    ).catch(() => null);
    if (!accepted) throw signal?.aborted ? signal.reason : error;
    return validateRunAcceptance(conversationId, accepted);
  }

  function validateRunAcceptance(conversationId: string, accepted: KBrainRunAccepted) {
    if (accepted.version !== KBRAIN_PROTOCOL_VERSION) {
      throw new Error(`Unsupported K-brain protocol ${String(accepted.version)}`);
    }
    if (
      accepted.conversation_id !== conversationId ||
      !accepted.run_id ||
      !Number.isSafeInteger(accepted.accepted_seq) ||
      accepted.accepted_seq < 1
    ) {
      throw new Error("Malformed K-brain run acceptance");
    }
    return accepted;
  }

  /** 按 client_request_id 查已接受的运行；未接受时返回 null（404）。 */
  async function lookupRun(
    conversationId: string,
    clientRequestId: string,
    signal?: AbortSignal,
  ): Promise<KBrainRunAccepted | null> {
    try {
      return await request<KBrainRunAccepted>(
        `/v1/sessions/${encodeURIComponent(conversationId)}/runs?client_request_id=${encodeURIComponent(clientRequestId)}`,
        { signal },
      );
    } catch (error) {
      if ((error as { status?: number }).status === 404) return null;
      throw error;
    }
  }

  async function getGoal(conversationId: string, signal?: AbortSignal): Promise<KBrainGoalState> {
    return request<KBrainGoalState>(`/v1/sessions/${encodeURIComponent(conversationId)}/goal`, {
      signal,
    });
  }

  async function postGoal(
    conversationId: string,
    input: KBrainGoalRequest,
    signal?: AbortSignal,
  ): Promise<KBrainGoalState> {
    // Goal turns are runs too: K-brain reuses these options for every continuation.
    const body =
      input.action === "set" || input.action === "resume"
        ? {
            ...input,
            run: {
              ...input.run,
              conversation_id: conversationId,
              options: await scopedRunOptions(input.run.options, signal),
            },
          }
        : input;
    const state =
      input.action === "set" || input.action === "resume"
        ? await postRunRequest<KBrainGoalState>(
            conversationId,
            input.run.client_request_id,
            "goal",
            JSON.stringify(body),
            signal,
          )
        : await request<KBrainGoalState>(
            `/v1/sessions/${encodeURIComponent(conversationId)}/goal`,
            { method: "POST", body: JSON.stringify(body), signal },
          );
    if (state.version !== KBRAIN_PROTOCOL_VERSION || state.conversation_id !== conversationId) {
      throw new Error("Malformed K-brain goal response");
    }
    return state;
  }

  /** 把不经过模型的“/”指令和结果作为一问一答写进会话历史。 */
  async function recordCommandNote(
    conversationId: string,
    command: string,
    result: string,
  ): Promise<void> {
    await request<unknown>(`/v1/sessions/${encodeURIComponent(conversationId)}/command-notes`, {
      method: "POST",
      body: JSON.stringify({ command, result }),
    });
  }

  async function listLoops(conversationId: string): Promise<KBrainSessionLoop[]> {
    const result = await request<{ loops?: KBrainSessionLoop[] }>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/loops`,
    );
    return result.loops ?? [];
  }

  async function createLoop(
    conversationId: string,
    input: { cron?: string; interval: string; prompt: string; reasoning?: string },
  ): Promise<KBrainSessionLoop> {
    return request<KBrainSessionLoop>(`/v1/sessions/${encodeURIComponent(conversationId)}/loops`, {
      method: "POST",
      body: JSON.stringify(input),
    });
  }

  async function cancelLoop(conversationId: string, loopId: string): Promise<void> {
    await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/loops/${encodeURIComponent(loopId)}/cancel`,
      { method: "POST", body: "{}" },
    );
  }

  async function listCommands(workdir?: string): Promise<KBrainSlashCommand[]> {
    const query = workdir?.trim() ? `?workdir=${encodeURIComponent(workdir.trim())}` : "";
    const result = await request<{ commands?: KBrainSlashCommand[] }>(`/v1/commands${query}`);
    return result.commands ?? [];
  }

  async function cancelRun(conversationId: string, runId: string): Promise<void> {
    await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/runs/${encodeURIComponent(runId)}/cancel`,
      {
        method: "POST",
        body: JSON.stringify({
          conversation_id: conversationId,
          run_id: runId,
        }),
      },
    );
  }

  async function closeSession(conversationId: string): Promise<void> {
    await request<unknown>(`/v1/sessions/${encodeURIComponent(conversationId)}/close`, {
      method: "POST",
      body: JSON.stringify({ conversation_id: conversationId }),
    });
  }

  /**
   * Capability question_selected_labels: multi-select answers go as `selected_labels`.
   * Older backends reject the field as unknown (400), so without the capability, or when
   * /v1/health cannot be read, the answers go as joined labels marked custom. Read fresh
   * for each answer that needs it, so a backend updated mid-session is seen.
   */
  async function answersForBackend(
    answers: KBrainQuestionAnswer[],
  ): Promise<KBrainQuestionAnswer[]> {
    if (!answers.some((answer) => (answer.selected_labels?.length ?? 0) > 0)) return answers;
    const structured = await getHealth().then(
      (health) => hasFrozenCapability(health, KBRAIN_QUESTION_SELECTED_LABELS_CAPABILITY),
      () => false,
    );
    return structured ? answers : answers.map(legacyKBrainQuestionAnswer);
  }

  async function resolveQuestion(
    conversationId: string,
    questionId: string,
    runId: string,
    input: KBrainQuestionAnswer[],
  ): Promise<void> {
    const answers = await answersForBackend(input);
    await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/questions/${encodeURIComponent(questionId)}`,
      {
        method: "POST",
        body: JSON.stringify({
          conversation_id: conversationId,
          question_id: questionId,
          run_id: runId,
          answers,
        }),
      },
    );
  }

  /**
   * Answers an MCP form elicitation. `content` goes only with accept. A 400 leaves the form
   * pending and carries K-brain's per-field messages; 404 and 409 mean the request is gone
   * (unknown, already answered or no longer pending). Only the MCP server keeps the content:
   * nothing here logs or stores it.
   */
  async function answerElicitation(
    conversationId: string,
    elicitationId: string,
    runId: string,
    action: McpElicitationAction,
    content?: McpElicitationContent,
  ): Promise<McpElicitationSubmitOutcome> {
    let response: Response;
    try {
      response = await fetchKBrain(
        `/v1/sessions/${encodeURIComponent(conversationId)}/elicitations/${encodeURIComponent(elicitationId)}`,
        {
          method: "POST",
          body: JSON.stringify({
            conversation_id: conversationId,
            run_id: runId,
            elicitation_id: elicitationId,
            action,
            ...(action === "accept" ? { content: content ?? {} } : {}),
          }),
        },
        inputOptions,
      );
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
    if (response.ok) return { ok: true };
    const body = await response.text().catch(() => "");
    let message = body.trim();
    let fieldErrors: Record<string, string> | undefined;
    try {
      const parsed = JSON.parse(body) as { error?: unknown; field_errors?: unknown };
      if (typeof parsed.error === "string" && parsed.error) message = parsed.error;
      if (isRecord(parsed.field_errors)) {
        fieldErrors = {};
        for (const [name, text] of Object.entries(parsed.field_errors)) {
          if (name && typeof text === "string") fieldErrors[name] = text;
        }
      }
    } catch {
      // Keep the raw body for non-JSON errors.
    }
    return {
      ok: false,
      message: message || `K-brain request failed (${response.status})`,
      ...(fieldErrors && Object.keys(fieldErrors).length > 0 ? { fieldErrors } : {}),
    };
  }

  async function resolveClientTool(
    conversationId: string,
    callId: string,
    runId: string,
    result: KBrainClientToolResult,
  ): Promise<void> {
    await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/client-tools/${encodeURIComponent(callId)}`,
      {
        method: "POST",
        body: JSON.stringify({ conversation_id: conversationId, run_id: runId, ...result }),
      },
    );
  }

  async function resolvePermission(
    conversationId: string,
    permissionId: string,
    decision: "allow_once" | "allow_always" | "reject",
    runId = "",
    reason?: string,
    scope?: string,
  ): Promise<void> {
    await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/permissions/${encodeURIComponent(permissionId)}`,
      {
        method: "POST",
        body: JSON.stringify({
          conversation_id: conversationId,
          run_id: runId,
          decision: {
            permission_id: permissionId,
            decision,
            ...(reason ? { reason } : {}),
            ...(scope ? { scope } : {}),
          },
        }),
      },
    );
  }

  function subscribe(
    conversationId: string,
    afterSeq: number,
    handlers: KBrainEventHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    return readEventStream(
      `/v1/sessions/${encodeURIComponent(conversationId)}/events?after_seq=${encodeURIComponent(String(afterSeq))}`,
      conversationId,
      afterSeq,
      true,
      handlers,
      signal,
    );
  }

  /** The session's subagents, foreground and background, oldest first. */
  function listSubagents(conversationId: string, signal?: AbortSignal) {
    return request<KBrainSubagentList>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/subagents`,
      { signal },
    );
  }

  /** One subagent's read-only transcript so far, running or ended. */
  function getSubagentTranscript(conversationId: string, taskId: string, signal?: AbortSignal) {
    return request<KBrainSubagentTranscript>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/subagents/${encodeURIComponent(taskId)}`,
      { signal },
    );
  }

  /** Stops one subagent; the parent run goes on. */
  async function cancelSubagent(conversationId: string, taskId: string): Promise<void> {
    await request<unknown>(
      `/v1/sessions/${encodeURIComponent(conversationId)}/subagents/${encodeURIComponent(taskId)}/cancel`,
      { method: "POST", body: "{}" },
    );
  }

  /** Follows one subagent's events; the stream ends after its terminal event. Its
   *  sequence numbers are the session's, so they increase but skip other events. */
  function subscribeSubagent(
    conversationId: string,
    taskId: string,
    afterSeq: number,
    handlers: KBrainEventHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    return readEventStream(
      `/v1/sessions/${encodeURIComponent(conversationId)}/subagents/${encodeURIComponent(taskId)}/events?after_seq=${encodeURIComponent(String(afterSeq))}`,
      conversationId,
      afterSeq,
      false,
      handlers,
      signal,
    );
  }

  async function readEventStream(
    path: string,
    conversationId: string,
    afterSeq: number,
    contiguous: boolean,
    handlers: KBrainEventHandlers,
    signal?: AbortSignal,
  ): Promise<void> {
    const response = await fetchKBrain(
      path,
      {
        headers: { Accept: "text/event-stream" },
        signal,
      },
      inputOptions,
    );
    if (!response.ok) throw await readError(response);
    if (!response.body) throw new Error("K-brain event stream has no body");
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const records = createSseRecordSplitter();
    let lastSeq = afterSeq;
    const abortReader = () => {
      void reader.cancel().catch(() => undefined);
    };
    signal?.addEventListener("abort", abortReader, { once: true });
    const consume = (record: string) => {
      let data = "";
      for (const line of record.split(/\r?\n/)) {
        if (line.startsWith("data:")) data += line.slice(5).trimStart();
      }
      if (!data) return;
      try {
        const event = JSON.parse(data) as KBrainEvent;
        if (event.version !== KBRAIN_PROTOCOL_VERSION) {
          throw new Error(`Unsupported K-brain protocol ${String(event.version)}`);
        }
        if (event.conversation_id !== conversationId) {
          throw new Error("K-brain event belongs to a different conversation");
        }
        if (
          !Number.isSafeInteger(event.seq) ||
          (contiguous ? event.seq !== lastSeq + 1 : event.seq <= lastSeq)
        ) {
          throw new Error(
            `Malformed K-brain event sequence: expected ${lastSeq + 1}, got ${String(event.seq)}`,
          );
        }
        lastSeq = event.seq;
        handlers.onEvent(event);
      } catch (error) {
        const normalized = error instanceof Error ? error : new Error(String(error));
        handlers.onError?.(normalized);
        throw normalized;
      }
    };
    try {
      while (true) {
        const next = await reader.read();
        if (next.done) break;
        for (const record of records.push(decoder.decode(next.value, { stream: true }))) {
          consume(record);
        }
      }
      for (const record of records.push(decoder.decode())) consume(record);
      if (records.rest().trim())
        throw new Error("K-brain event stream ended with an incomplete event");
    } finally {
      signal?.removeEventListener("abort", abortReader);
      await reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
  }

  return {
    ...createKBrainQueueClient(inputOptions),
    createSession,
    requestMemory,
    filesystem,
    searchHistory,
    importLegacyHistory,
    listSessions,
    createSessionSnapshot,
    getSessionSnapshot,
    releaseSessionSnapshot,
    getSessionChanges,
    getSessionWorkdirs,
    listModels,
    discoverProviderModels,
    probeProvider,
    revealProviderSecrets,
    getSettings,
    updateSettings,
    getMcpSettings,
    updateMcpSettings,
    reloadMcp,
    discoverMcpTools,
    searchMcpTools,
    callMcpTool,
    generateText,
    compactSession,
    getCapabilities,
    getHealth,
    sessionsExist,
    getSession,
    updateSession,
    startRun,
    recoverRunAcceptance,
    reconcileRoleDraftPost,
    lookupRun,
    getGoal,
    postGoal,
    listCommands,
    recordCommandNote,
    listLoops,
    createLoop,
    cancelLoop,
    cancelRun,
    closeSession,
    resolvePermission,
    resolveQuestion,
    resolveClientTool,
    answerElicitation,
    supportsMcpElicitation,
    getHistory,
    listCheckpoints,
    checkpointPreview,
    checkpointRewind,
    branchSession,
    editSession,
    deleteSession,
    getShare,
    setShare,
    resolveShareToken,
    subscribe,
    listSubagents,
    getSubagentTranscript,
    cancelSubagent,
    subscribeSubagent,
  };
}

export type KBrainClient = ReturnType<typeof createKBrainClient>;
