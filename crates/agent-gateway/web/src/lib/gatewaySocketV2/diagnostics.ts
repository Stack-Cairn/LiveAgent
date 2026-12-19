// The connection test and the diagnostics export over the Gateway: snake_case
// payload → proto request, and the desktop's answer → the shape the page reads.

import { create } from "@bufbuild/protobuf";
import {
  type AgentEnvelope,
  DiagnosticsLogsRequestSchema,
  type GatewayEnvelope,
  ProviderCustomHeaderSchema,
  ProviderCustomHeadersSchema,
  ProviderProbeRequestSchema,
} from "@/lib/proto/gen/proto/v2/gateway_pb";

type J = Record<string, unknown>;

const str = (value: unknown): string => (typeof value === "string" ? value : "");
const trimStr = (value: unknown): string => str(value).trim();

/**
 * The custom headers of a provider draft, shared by `provider.models` and
 * `provider.probe`. Presence is the meaning: without `custom_headers` the
 * desktop falls back to the stored provider, and an empty array says the draft
 * cleared them.
 */
export function providerCustomHeaders(value: unknown) {
  if (!Array.isArray(value)) return undefined;
  return create(ProviderCustomHeadersSchema, {
    headers: value.map((header) =>
      create(ProviderCustomHeaderSchema, {
        name: trimStr((header as { key?: unknown } | null)?.key),
        value: str((header as { value?: unknown } | null)?.value),
      }),
    ),
  });
}

/**
 * The request of `provider.probe`, `provider.probe.check` and
 * `diagnostics.logs`; undefined for any other type. The probe takes the same
 * draft fields as `provider.models` plus the model for its chat step, and the
 * check only asks whether the backend can probe, without touching a provider.
 */
export function diagnosticsRequest(type: string, body: J): GatewayEnvelope["payload"] | undefined {
  switch (type) {
    case "provider.probe.check":
      return {
        case: "providerProbe",
        value: create(ProviderProbeRequestSchema, { checkOnly: true }),
      };
    case "provider.probe":
      return {
        case: "providerProbe",
        value: create(ProviderProbeRequestSchema, {
          providerType: trimStr(body.type),
          baseUrl: trimStr(body.base_url),
          apiKey: trimStr(body.api_key),
          useSystemProxy: body.use_system_proxy === true,
          modelsUrl: trimStr(body.models_url),
          providerId: trimStr(body.provider_id),
          isFullUrl: typeof body.is_full_url === "boolean" ? body.is_full_url : undefined,
          customHeaders: providerCustomHeaders(body.custom_headers),
          requestFormat: trimStr(body.request_format),
          model: trimStr(body.model),
        }),
      };
    case "diagnostics.logs":
      return { case: "diagnosticsLogs", value: create(DiagnosticsLogsRequestSchema, {}) };
    default:
      return undefined;
  }
}

type DiagnosticsResponse = Extract<
  AgentEnvelope["payload"],
  { case: "providerProbeResp" | "diagnosticsLogsResp" }
>;

/**
 * The desktop's answer as the page reads it. A backend without the capability
 * (or an endpoint that answers 404) says `unsupported`, and the page greys the
 * button out or exports without the backend log.
 */
export function diagnosticsAnswer(payload: DiagnosticsResponse, parse: (raw: string) => unknown) {
  if (payload.value.unsupported) return { available: false };
  if (payload.case === "diagnosticsLogsResp") {
    return { available: true, logs: parse(payload.value.logsJson) };
  }
  const probe = payload.value.probeJson.trim() ? parse(payload.value.probeJson) : null;
  return { available: true, probe };
}
