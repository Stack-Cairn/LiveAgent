import {
  DEFAULT_CHAT_TRANSCRIPT_WIDTH,
  MAX_CHAT_TRANSCRIPT_WIDTH,
  MIN_CHAT_TRANSCRIPT_WIDTH,
} from "@liveagent/ui/lib/transcript-width/transcriptWidthModel";
import type { ChatSidebarSettings, ChatTranscriptSettings, FontScaleSettings } from "./types";

export function normalizeStringArray(input: unknown): string[] {
  if (!Array.isArray(input)) return [];
  return input.map((item) => (typeof item === "string" ? item.trim() : "")).filter(Boolean);
}

const MAX_COLLAPSED_FAMILIES = 500;

/**
 * Folded sidebar families: unique trimmed IDs, newest kept when over the cap. IDs no longer
 * in the list are pruned by the sidebar, which knows the list; settings do not.
 */
export function normalizeCollapsedFamilies(input: unknown): string[] {
  return [...new Set(normalizeStringArray(input))].slice(-MAX_COLLAPSED_FAMILIES);
}

export function normalizeChatSidebarSettings(input: unknown): ChatSidebarSettings {
  const obj = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    projectsCollapsed: obj.projectsCollapsed === true,
    recentCollapsed: obj.recentCollapsed === true,
    collapsedFamilies: normalizeCollapsedFamilies(obj.collapsedFamilies),
  };
}

export function normalizePositiveInteger(input: unknown, fallback: number): number {
  const numeric =
    typeof input === "number" ? input : typeof input === "string" ? Number(input) : NaN;
  const value = Number.isFinite(numeric) ? Math.floor(numeric) : fallback;
  return value > 0 ? value : fallback;
}

export function normalizeIntegerInRange(
  input: unknown,
  min: number,
  max: number,
  fallback: number,
): number {
  const value = normalizePositiveInteger(input, fallback);
  return Math.min(max, Math.max(min, value));
}

/** Running child sessions above which StartSession asks first: 1 to 20, default 5. */
export function normalizeChildSessionLimit(input: unknown): number {
  return normalizeIntegerInRange(input, 1, 20, 5);
}

export function normalizeFontScale(value: unknown): number {
  const numberValue = typeof value === "number" && Number.isFinite(value) ? value : 1;
  return Math.min(1.4, Math.max(0.8, Math.round(numberValue * 100) / 100));
}

export function normalizeFontScaleSettings(input: unknown): FontScaleSettings {
  const obj = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    sidebar: normalizeFontScale(obj.sidebar),
    chat: normalizeFontScale(obj.chat),
    rightDock: normalizeFontScale(obj.rightDock),
    settings: normalizeFontScale(obj.settings),
  };
}

export function normalizeChatTranscriptSettings(input: unknown): ChatTranscriptSettings {
  const obj = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  return {
    width: normalizeIntegerInRange(
      obj.width,
      MIN_CHAT_TRANSCRIPT_WIDTH,
      MAX_CHAT_TRANSCRIPT_WIDTH,
      DEFAULT_CHAT_TRANSCRIPT_WIDTH,
    ),
    expandProcessByDefault: obj.expandProcessByDefault === true,
    showDetailedProgress: obj.showDetailedProgress === true,
    htmlPreviews: obj.htmlPreviews !== false,
  };
}
