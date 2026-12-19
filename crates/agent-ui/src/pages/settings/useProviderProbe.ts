import { probeProvider, providerProbeAvailable } from "@liveagent/adapters/providerSettings";
import {
  type ProviderProbeInput,
  type ProviderProbeResult,
  rememberProbeResult,
} from "@liveagent/ui/lib/diagnostics/probeResults";
import { isProviderProbeUnsupportedError } from "@liveagent/ui/lib/providers/providerProbe";
import { useCallback, useEffect, useRef, useState } from "react";

type ProviderProbeState =
  | { status: "idle" }
  | { status: "running" }
  /** `model` is the one sent for the chat step, if any. */
  | { status: "done"; result: ProviderProbeResult; model?: string }
  /** The request itself failed (backend unreachable, draft refused, timeout). */
  | { status: "error"; message: string };

/**
 * `unsupported` only after the backend answered that it lacks the probe;
 * `unknown` when the check itself failed (backend starting, timeout).
 */
export type ProviderProbeAvailability = "checking" | "available" | "unsupported" | "unknown";

export type ProviderProbeController = {
  availability: ProviderProbeAvailability;
  state: ProviderProbeState;
  run: () => void;
  dismiss: () => void;
};

const IDLE: ProviderProbeState = { status: "idle" };

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * "Test connection" of the provider editor: runs the backend probe on the
 * current draft. A result belongs to the draft it was run on, so editing the
 * draft (anything but the model picked for the chat step) drops a shown result
 * and the answer of a probe still in flight; unmounting does the same.
 *
 * Support is checked when the editor opens (the hook mounts with it). A check
 * that fails leaves the button usable: a click checks again before probing.
 */
export function useProviderProbe(input: ProviderProbeInput): ProviderProbeController {
  const [availability, setAvailability] = useState<ProviderProbeAvailability>("checking");
  const [state, setState] = useState<ProviderProbeState>(IDLE);
  const generation = useRef(0);
  const mounted = useRef(true);
  const draftKey = JSON.stringify({ ...input, model: undefined });

  useEffect(() => {
    mounted.current = true;
    providerProbeAvailable().then(
      (value) => {
        // A click may have settled it meanwhile; only the first answer counts here.
        if (!mounted.current) return;
        setAvailability((current) =>
          current === "checking" ? (value === true ? "available" : "unsupported") : current,
        );
      },
      () => {
        if (!mounted.current) return;
        setAvailability((current) => (current === "checking" ? "unknown" : current));
      },
    );
    return () => {
      mounted.current = false;
    };
  }, []);

  // biome-ignore lint/correctness/useExhaustiveDependencies: draftKey is the trigger; a changed draft invalidates the result.
  useEffect(() => {
    setState((current) => (current.status === "idle" ? current : IDLE));
    return () => {
      generation.current += 1;
    };
  }, [draftKey]);

  const run = useCallback(() => {
    if (availability === "unsupported") return;
    const started = ++generation.current;
    const current = () => generation.current === started;
    setState({ status: "running" });
    void (async () => {
      if (availability !== "available") {
        let supported: boolean;
        try {
          supported = (await providerProbeAvailable()) === true;
        } catch (error) {
          if (mounted.current) setAvailability("unknown");
          if (current()) setState({ status: "error", message: errorMessage(error) });
          return;
        }
        if (mounted.current) setAvailability(supported ? "available" : "unsupported");
        if (!supported) {
          if (current()) setState(IDLE);
          return;
        }
        if (!current()) return;
      }
      let result: ProviderProbeResult;
      try {
        result = await probeProvider(input);
      } catch (error) {
        if (isProviderProbeUnsupportedError(error)) {
          if (mounted.current) setAvailability("unsupported");
          if (current()) setState(IDLE);
          return;
        }
        if (current()) setState({ status: "error", message: errorMessage(error) });
        return;
      }
      // Kept for the diagnostics bundle even when the editor has moved on.
      rememberProbeResult(input.providerId || "draft", result);
      if (current()) {
        setState({ status: "done", result, ...(input.model ? { model: input.model } : {}) });
      }
    })();
  }, [availability, input]);

  const dismiss = useCallback(() => {
    generation.current += 1;
    setState(IDLE);
  }, []);

  return { availability, state, run, dismiss };
}
