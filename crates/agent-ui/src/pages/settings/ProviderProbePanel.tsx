import "@liveagent/ui/i18n/namespaces/settings";
import {
  Activity,
  CheckCircle2,
  Info,
  Loader2,
  Minus,
  X,
  XCircle,
} from "@liveagent/ui/components/IconSet";
import { Button } from "@liveagent/ui/components/ui/button";
import { IconButton } from "@liveagent/ui/components/ui/icon-button";
import {
  firstFailedProbeStep,
  type ProviderProbeResult,
  type ProviderProbeStep,
} from "@liveagent/ui/lib/diagnostics/probeResults";
import {
  formatProviderProbeDuration,
  PROVIDER_PROBE_ADDRESS_CLASS_LABEL_KEYS,
  PROVIDER_PROBE_HINT_KEYS,
  PROVIDER_PROBE_ROUTE_LABEL_KEYS,
  PROVIDER_PROBE_STATUS_LABEL_KEYS,
  PROVIDER_PROBE_STEP_LABEL_KEYS,
  providerProbeHints,
  providerProbeStepStatus,
  providerProbeSteps,
} from "@liveagent/ui/lib/providers/providerProbe";
import { cn } from "@liveagent/ui/lib/shared/utils";
import type { ProviderProbeController } from "./useProviderProbe";

type Translate = (key: string) => string;

/**
 * "Test connection" in the model list toolbar; disabled while a probe runs or is
 * unsupported. It stays usable when support could not be checked: a click checks again.
 */
export function ProviderProbeButton(props: {
  probe: ProviderProbeController;
  disabled?: boolean;
  className?: string;
  t: Translate;
}) {
  const { probe, disabled, className, t } = props;
  const running = probe.state.status === "running";
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn("gap-1.5", className)}
      aria-busy={running}
      disabled={
        disabled ||
        running ||
        probe.availability === "checking" ||
        probe.availability === "unsupported"
      }
      onClick={probe.run}
    >
      {running ? (
        <Loader2 className="size-3.5 animate-spin motion-reduce:animate-none" />
      ) : (
        <Activity className="size-3.5" />
      )}
      {running ? t("settings.providerProbe.running") : t("settings.providerProbe.action")}
    </Button>
  );
}

function StepRow(props: { step: ProviderProbeStep; tlsVersion?: string; t: Translate }) {
  const { step, tlsVersion, t } = props;
  const status = providerProbeStepStatus(step);
  const duration = status === "skipped" ? "" : formatProviderProbeDuration(step.durationMs);
  const note =
    status === "failed"
      ? step.error || step.errorCode
      : status === "ok"
        ? [step.detail, step.name === "tls" ? tlsVersion : undefined].filter(Boolean).join(" · ")
        : step.detail;
  return (
    <li data-probe-step={step.name} data-probe-status={status}>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        {status === "ok" ? (
          <CheckCircle2 className="size-3.5 shrink-0 text-success" />
        ) : status === "failed" ? (
          <XCircle className="size-3.5 shrink-0 text-destructive" />
        ) : (
          <Minus className="size-3.5 shrink-0 text-muted-foreground" />
        )}
        <span className="font-medium">{t(PROVIDER_PROBE_STEP_LABEL_KEYS[step.name])}</span>
        <span
          className={cn(
            status === "ok" && "text-success",
            status === "failed" && "text-destructive",
            status === "skipped" && "text-muted-foreground",
          )}
        >
          {t(PROVIDER_PROBE_STATUS_LABEL_KEYS[status])}
        </span>
        {status !== "skipped" && step.status ? (
          <span className="tabular-nums text-muted-foreground">HTTP {step.status}</span>
        ) : null}
        {duration ? (
          <span className="ml-auto tabular-nums text-muted-foreground">{duration}</span>
        ) : null}
      </div>
      {note ? (
        <p
          className={cn(
            "mt-0.5 whitespace-pre-wrap break-words pl-5 [overflow-wrap:anywhere]",
            status === "failed" ? "text-destructive" : "text-muted-foreground",
          )}
        >
          {note}
        </p>
      ) : null}
    </li>
  );
}

function ProbeResult(props: {
  result: ProviderProbeResult;
  model?: string;
  onDismiss: () => void;
  t: Translate;
}) {
  const { result, model, onDismiss, t } = props;
  const failed = firstFailedProbeStep(result);
  const headline = result.ok
    ? t("settings.providerProbe.resultOk")
    : failed
      ? t("settings.providerProbe.resultFailedAt").replace("{step}", () =>
          t(PROVIDER_PROBE_STEP_LABEL_KEYS[failed.name]),
        )
      : t("settings.providerProbe.resultFailed");
  const route = [
    result.endpoint,
    t(PROVIDER_PROBE_ADDRESS_CLASS_LABEL_KEYS[result.addressClass]),
    t(PROVIDER_PROBE_ROUTE_LABEL_KEYS[result.proxy.route]),
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <div
      className={cn(
        "max-h-64 shrink-0 overflow-y-auto border-b bg-muted/20 px-3 py-2 text-xs leading-5",
        // One-column layout: leave the model list most of the tile.
        "max-[640px]:max-h-40",
      )}
      data-provider-probe={result.ok ? "ok" : "failed"}
    >
      <div className="flex items-start gap-2">
        {result.ok ? (
          <CheckCircle2 className="mt-1 size-3.5 shrink-0 text-success" />
        ) : (
          <XCircle className="mt-1 size-3.5 shrink-0 text-destructive" />
        )}
        <div className="min-w-0 flex-1">
          <p className={cn("break-words font-medium", !result.ok && "text-destructive")}>
            {headline}
          </p>
          <p className="text-muted-foreground [overflow-wrap:anywhere]" data-probe-route>
            {route}
          </p>
          {model ? (
            <p className="text-muted-foreground [overflow-wrap:anywhere]">
              {t("settings.providerProbe.model").replace("{model}", () => model)}
            </p>
          ) : null}
        </div>
        <IconButton
          type="button"
          size="icon-xs"
          className="shrink-0"
          label={t("settings.providerProbe.dismiss")}
          onClick={onDismiss}
        >
          <X className="size-3.5" />
        </IconButton>
      </div>
      <ul className="mt-2 space-y-1.5">
        {providerProbeSteps(result).map((step) => (
          <StepRow key={step.name} step={step} tlsVersion={result.tls?.version} t={t} />
        ))}
      </ul>
      {providerProbeHints(result).map((hint) => (
        <p
          key={hint}
          data-probe-hint={hint}
          className="mt-2 flex items-start gap-2 rounded-md border border-info/20 bg-info/10 px-2 py-1.5"
        >
          <Info className="mt-1 size-3.5 shrink-0 text-info" />
          <span className="min-w-0 flex-1 break-words">{t(PROVIDER_PROBE_HINT_KEYS[hint])}</span>
        </p>
      ))}
    </div>
  );
}

/** Strip under the model list toolbar: probe result, request failure, or why it is unavailable. */
export function ProviderProbePanel({ probe, t }: { probe: ProviderProbeController; t: Translate }) {
  const { availability, state } = probe;
  if (availability === "unsupported") {
    return (
      <p
        className="border-b bg-muted/20 px-3 py-2 text-xs leading-5 text-muted-foreground"
        data-probe-availability="unsupported"
      >
        {t("settings.providerProbe.unsupported")}
      </p>
    );
  }
  return (
    <div role="status" aria-live="polite">
      {availability === "unknown" && state.status !== "running" ? (
        <p
          className="border-b bg-muted/20 px-3 py-2 text-xs leading-5 text-muted-foreground"
          data-probe-availability="unknown"
        >
          {t("settings.providerProbe.availabilityUnknown")}
        </p>
      ) : null}
      {state.status === "running" ? (
        <p className="border-b bg-muted/20 px-3 py-2 text-xs leading-5 text-muted-foreground">
          {t("settings.providerProbe.runningHint")}
        </p>
      ) : null}
      {state.status === "error" ? (
        <div
          className={cn(
            "flex items-start gap-2 border-b border-destructive/30 bg-destructive/10 px-3 py-2",
            "text-xs leading-5 text-destructive",
          )}
        >
          <p className="min-w-0 flex-1 whitespace-pre-wrap [overflow-wrap:anywhere]">
            {t("settings.providerProbe.requestFailed").replace("{error}", () => state.message)}
          </p>
          <IconButton
            type="button"
            size="icon-xs"
            className="shrink-0"
            label={t("settings.providerProbe.dismiss")}
            onClick={probe.dismiss}
          >
            <X className="size-3.5" />
          </IconButton>
        </div>
      ) : null}
      {state.status === "done" ? (
        <ProbeResult result={state.result} model={state.model} onDismiss={probe.dismiss} t={t} />
      ) : null}
    </div>
  );
}
