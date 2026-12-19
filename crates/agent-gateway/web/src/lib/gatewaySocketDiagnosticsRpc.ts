import { PROVIDER_PROBE_CHECK_TIMEOUT_MS, PROVIDER_PROBE_TIMEOUT_MS } from "./gatewaySocketShared";
import { GatewayWebSocketTransport } from "./gatewaySocketTransport";
import type { GatewayDiagnosticsLogsAnswer, GatewayProviderProbeAnswer } from "./gatewayTypes";

/** 连接探测与诊断导出的请求。单独放一层，`GatewayWebSocketRpcClient` 继承它。 */
export class GatewayDiagnosticsRpcClient extends GatewayWebSocketTransport {
  /** 服务商设置的“测试连接”：由 K-brain 分步探测（DNS、连接、TLS、模型列表、对话）。
   *  `probe` 是 K-brain 的应答原文；后端不支持时返回 `{ available: false }`。探测会真的
   *  发请求，断线后不自动重放。 */
  async providerProbe(input: {
    type: string;
    baseUrl: string;
    apiKey?: string;
    useSystemProxy?: boolean;
    modelsUrl?: string;
    providerId?: string;
    isFullUrl?: boolean;
    customHeaders?: readonly { key: string; value: string }[];
    requestFormat?: string;
    model?: string;
  }): Promise<GatewayProviderProbeAnswer> {
    return this.request<GatewayProviderProbeAnswer>(
      "provider.probe",
      {
        type: input.type,
        base_url: input.baseUrl,
        api_key: input.apiKey ?? "",
        use_system_proxy: input.useSystemProxy === true,
        models_url: input.modelsUrl ?? "",
        provider_id: input.providerId ?? "",
        is_full_url: input.isFullUrl,
        custom_headers: input.customHeaders,
        request_format: input.requestFormat ?? "",
        model: input.model ?? "",
      },
      // K-brain 给整个探测 30 秒，桌面端转发再留 15 秒；默认的 30 秒请求超时不够。
      { timeoutMs: PROVIDER_PROBE_TIMEOUT_MS },
    );
  }

  /** 只问后端是否支持连接探测，不触碰服务商。查不到（离线、超时、连接错误）时抛错，
   *  不当作“不支持”；不自动重放，调用方在点击时再查。 */
  async providerProbeAvailable(): Promise<boolean> {
    const answer = await this.request<GatewayProviderProbeAnswer>(
      "provider.probe.check",
      {},
      { timeoutMs: PROVIDER_PROBE_CHECK_TIMEOUT_MS },
    );
    return answer.available === true;
  }

  /** 诊断导出：K-brain 进程内脱敏后的日志尾部（只读，重连后可重发）。后端不支持时
   *  返回 `{ available: false }`。 */
  async diagnosticsLogs(): Promise<GatewayDiagnosticsLogsAnswer> {
    return this.requestWithRecovery<GatewayDiagnosticsLogsAnswer>("diagnostics.logs", {});
  }
}
