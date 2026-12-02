// Session roles (K-brain capability session_roles). The role table lives in K-brain only; the
// settings carry the loaded copy and its revision. Validation mirrors K-brain's validateRole
// (internal/resources/roles.go), so the form rejects what K-brain would reject. Field names of
// the wire shape live here and in the host's K-brain client only.

import type { AppSettings, ReasoningLevel, Role, RoleAvatar, RoleAvatarColor } from "./types";

export const ROLE_AVATAR_COLORS: readonly RoleAvatarColor[] = [
  "gray",
  "red",
  "orange",
  "yellow",
  "green",
  "teal",
  "blue",
  "purple",
];

/** K-brain's limits; lengths count characters (code points), as K-brain does. */
export const ROLE_LIMITS = {
  roles: 128,
  name: 40,
  description: 200,
  prompt: 20000,
  glyphChars: 8,
  glyphBytes: 32,
  model: 256,
} as const;

const ROLE_ID = /^[A-Za-z0-9_-]{1,64}$/;
const REASONING: readonly string[] = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const ZERO_WIDTH_JOINER = "‍";

/** The role as K-brain reads and writes it (`/v1/roles`, Gateway settings sync). */
export type RoleWire = {
  id: string;
  name: string;
  description: string;
  prompt: string;
  enabled: boolean;
  avatar?: { glyph: string; color: string };
  model?: { provider: string; model: string; reasoning?: string };
  access?: string;
};

/** The part of a session's role snapshot a summary carries: no prompt, never changes. */
export type SessionRole = {
  id: string;
  name: string;
  avatar?: RoleAvatar;
  access?: "readonly";
};

const chars = (text: string) => [...text].length;
const hasControl = (text: string) => /\p{Cc}/u.test(text);
const hasFormat = (text: string) => /\p{Cf}/u.test(text);

function oneLine(text: string) {
  return !hasControl(text) && !hasFormat(text);
}

function multiLine(text: string) {
  return !/[^\P{Cc}\n\r\t]/u.test(text);
}

function glyphText(glyph: string) {
  return !hasControl(glyph) && !hasFormat(glyph.replaceAll(ZERO_WIDTH_JOINER, ""));
}

function readString(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function readAvatar(value: unknown): RoleAvatar | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const glyph = readString(source.glyph).trim();
  if (!glyph) return undefined;
  const color = ROLE_AVATAR_COLORS.find((item) => item === source.color) ?? "gray";
  return { glyph, color };
}

function readModel(value: unknown): Role["model"] {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const model = readString(source.model).trim();
  if (!model) return undefined;
  const reasoning = readString(source.reasoning).trim();
  return {
    // The settings shape names the provider customProviderId, the wire shape provider.
    customProviderId: readString(source.customProviderId ?? source.provider).trim(),
    model,
    ...(REASONING.includes(reasoning) ? { reasoning: reasoning as ReasoningLevel } : {}),
  };
}

/** A role read from the settings or the wire shape; undefined when it has no usable ID. */
function readRole(value: unknown): Role | undefined {
  if (!value || typeof value !== "object") return undefined;
  const source = value as Record<string, unknown>;
  const id = readString(source.id).trim();
  if (!ROLE_ID.test(id)) return undefined;
  const avatar = readAvatar(source.avatar);
  const model = readModel(source.model);
  return {
    id,
    name: readString(source.name).trim(),
    description: readString(source.description),
    prompt: readString(source.prompt),
    enabled: source.enabled === true,
    ...(avatar ? { avatar } : {}),
    ...(model ? { model } : {}),
    ...(source.access === "readonly" ? { access: "readonly" as const } : {}),
  };
}

/** Roles of either shape, first of each ID kept, at most K-brain's count. */
export function rolesFromWire(input: unknown): Role[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const roles: Role[] = [];
  for (const value of input) {
    const role = readRole(value);
    if (!role || seen.has(role.id) || roles.length >= ROLE_LIMITS.roles) continue;
    seen.add(role.id);
    roles.push(role);
  }
  return roles;
}

export function rolesToWire(roles: readonly Role[]): RoleWire[] {
  return roles.map((role) => ({
    id: role.id,
    name: role.name,
    description: role.description,
    prompt: role.prompt,
    enabled: role.enabled,
    ...(role.avatar ? { avatar: { glyph: role.avatar.glyph, color: role.avatar.color } } : {}),
    ...(role.model
      ? {
          model: {
            provider: role.model.customProviderId,
            model: role.model.model,
            ...(role.model.reasoning ? { reasoning: role.model.reasoning } : {}),
          },
        }
      : {}),
    ...(role.access === "readonly" ? { access: "readonly" } : {}),
  }));
}

/** The settings' role fields: the table, and its revision only when the backend has roles. */
export function normalizeRoleSettings(
  input: Partial<AppSettings>,
): Pick<AppSettings, "roles" | "rolesRevision"> {
  const revision = input.rolesRevision;
  return {
    roles: rolesFromWire(input.roles),
    ...(typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0
      ? { rolesRevision: revision }
      : {}),
  };
}

export function updateRoles(prev: AppSettings, roles: readonly Role[]): AppSettings {
  return { ...prev, roles: rolesFromWire(roles) };
}

export type RoleFieldProblem = "name" | "description" | "prompt" | "glyph" | "model";

/** The first field K-brain would reject (validateRole), or null. */
export function roleFieldProblem(role: Omit<Role, "id" | "enabled">): RoleFieldProblem | null {
  const name = role.name.trim();
  if (!name || chars(name) > ROLE_LIMITS.name || !oneLine(name)) return "name";
  if (chars(role.description) > ROLE_LIMITS.description || !multiLine(role.description)) {
    return "description";
  }
  if (chars(role.prompt) > ROLE_LIMITS.prompt || !multiLine(role.prompt)) return "prompt";
  const glyph = role.avatar?.glyph.trim();
  if (
    role.avatar &&
    (!glyph ||
      chars(glyph) > ROLE_LIMITS.glyphChars ||
      new TextEncoder().encode(glyph).length > ROLE_LIMITS.glyphBytes ||
      !glyphText(glyph))
  ) {
    return "glyph";
  }
  const model = role.model;
  if (
    model &&
    (!model.model.trim() ||
      chars(model.model) > ROLE_LIMITS.model ||
      !oneLine(model.model) ||
      chars(model.customProviderId) > ROLE_LIMITS.model ||
      !oneLine(model.customProviderId))
  ) {
    return "model";
  }
  return null;
}

/** User text on one line for display: format characters removed, control characters spaced. */
export function roleDisplayText(text: string): string {
  return text
    .replace(/\p{Cf}/gu, "")
    .replace(/\p{Cc}+/gu, " ")
    .trim();
}

/** The first grapheme of an avatar glyph, so an emoji sequence is never cut in half. */
export function roleGlyph(glyph: string): string {
  const text = glyph.replace(/\p{Cc}/gu, "").trim();
  if (!text) return "";
  const Segmenter = (Intl as { Segmenter?: typeof Intl.Segmenter }).Segmenter;
  if (Segmenter) {
    for (const { segment } of new Segmenter(undefined, { granularity: "grapheme" }).segment(text)) {
      return segment;
    }
  }
  return [...text][0] ?? "";
}

/**
 * A summary's `role`. Only the backend's field marks a role; text is cleaned for display, an
 * unknown color reads as gray and any access value other than default reads as read-only.
 */
export function readSessionRole(value: unknown): SessionRole | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const source = value as Record<string, unknown>;
  const id = roleDisplayText(readString(source.id));
  if (!id) return undefined;
  const avatar = readAvatar(source.avatar);
  const glyph = avatar ? roleGlyph(avatar.glyph) : "";
  const access = readString(source.access).trim();
  return {
    id,
    name: roleDisplayText(readString(source.name)) || id,
    ...(avatar && glyph ? { avatar: { glyph, color: avatar.color } } : {}),
    ...(access && access !== "default" ? { access: "readonly" as const } : {}),
  };
}

export function sameSessionRole(left?: SessionRole, right?: SessionRole): boolean {
  return (
    left === right ||
    (left?.id === right?.id &&
      left?.name === right?.name &&
      left?.avatar?.glyph === right?.avatar?.glyph &&
      left?.avatar?.color === right?.avatar?.color &&
      left?.access === right?.access)
  );
}
