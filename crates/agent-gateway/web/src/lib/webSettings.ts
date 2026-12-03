import { redactSettingsForWebStorage } from "@liveagent/ui/lib/settings/sync";
import { type AppSettings, getDefaultSettings, normalizeSettings } from "@/lib/settings";
import { WEB_SETTINGS_STORAGE_KEY } from "./webLocale";

export type WebSettingsSaveState =
  | { status: "idle" }
  | { status: "saving" }
  | { status: "saved" }
  // Kept in this browser only: the settings target does not store these fields.
  | { status: "savedOnDevice" }
  // Role edits sent, but the desktop never confirmed writing them to K-brain.
  | { status: "unconfirmed" }
  | { status: "error"; message: string; roles?: boolean };

export function getWebDefaultSettings(token: string): AppSettings {
  const defaults = getDefaultSettings();
  return normalizeSettings({
    ...defaults,
    system: {
      ...defaults.system,
      executionMode: "tools",
      workdir: "",
    },
    remote: {
      ...defaults.remote,
      enabled: token.trim() !== "",
      gatewayUrl: typeof window !== "undefined" ? window.location.origin : "",
      token: token.trim(),
    },
  });
}

export function loadWebSettings(token: string): AppSettings {
  const fallback = getWebDefaultSettings(token);
  try {
    const raw = window.localStorage.getItem(WEB_SETTINGS_STORAGE_KEY);
    if (!raw) {
      return fallback;
    }
    const parsed = JSON.parse(raw) as Partial<AppSettings> | null;
    const normalized = redactSettingsForWebStorage(
      normalizeSettings({
        ...fallback,
        ...(parsed ?? {}),
        remote: {
          ...fallback.remote,
          ...(parsed?.remote ?? {}),
          gatewayUrl: fallback.remote.gatewayUrl,
          token: token.trim(),
          enabled: token.trim() !== "" || parsed?.remote?.enabled === true,
        },
      }),
    );
    persistWebSettings(normalized);
    return normalized;
  } catch {
    return fallback;
  }
}

export function persistWebSettings(settings: AppSettings): void {
  const redacted = redactSettingsForWebStorage(settings);
  window.localStorage.setItem(
    WEB_SETTINGS_STORAGE_KEY,
    JSON.stringify({
      ...redacted,
      // Keep the active login token in memory; it is supplied by the current
      // Gateway session again when loading these preferences.
      remote: { ...redacted.remote, token: "" },
    }),
  );
}
