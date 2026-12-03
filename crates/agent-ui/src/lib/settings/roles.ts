// Session roles (K-brain capability session_roles). The role table lives in K-brain only; the
// settings carry the loaded copy and its revision. Validation mirrors K-brain's validateRole
// (internal/resources/roles.go), so the form rejects what K-brain would reject. Field names of
// the wire shape live here and in the host's K-brain client only.

// The role limit explanation (explainRoleSaveError) lives with the other role texts.
import "@liveagent/ui/i18n/namespaces/roles";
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
  // An access value this version does not know reads as read-only, as summaries do.
  const access = readString(source.access).trim();
  return {
    id,
    name: readString(source.name).trim(),
    description: readString(source.description),
    prompt: readString(source.prompt),
    enabled: source.enabled === true,
    ...(avatar ? { avatar } : {}),
    ...(model ? { model } : {}),
    ...(access && access !== "default" ? { access: "readonly" as const } : {}),
  };
}

/**
 * Each role as K-brain last sent it. A newer K-brain may send values this version does not
 * know (an access value, a color, a reasoning level, a field); they are shown with fallbacks
 * and written back unchanged unless the user changed that field.
 */
const wireOriginals = new Map<string, Record<string, unknown>>();

/**
 * Forgets what K-brain sent for these roles (deleted, or about to be created anew), or for all
 * of them (another K-brain), so a role created with the same ID carries only its own fields.
 */
export function forgetRoleWireOriginals(ids?: Iterable<string>) {
  if (!ids) wireOriginals.clear();
  else for (const id of ids) wireOriginals.delete(id);
}

function readRoles(input: unknown, fromWire: boolean): Role[] {
  if (!Array.isArray(input)) return [];
  const seen = new Set<string>();
  const roles: Role[] = [];
  for (const value of input) {
    const role = readRole(value);
    if (!role || seen.has(role.id)) continue;
    seen.add(role.id);
    roles.push(role);
    const source = value as Record<string, unknown>;
    const model = source.model as Record<string, unknown> | undefined;
    // The settings shape names the provider customProviderId; only the wire shape is kept.
    if (fromWire && !(model && typeof model === "object" && "customProviderId" in model)) {
      wireOriginals.set(role.id, { ...source });
    }
  }
  // A wire table is whole: a role it no longer has was deleted.
  if (fromWire) {
    for (const id of [...wireOriginals.keys()]) if (!seen.has(id)) wireOriginals.delete(id);
  }
  return roles;
}

/**
 * Roles of either shape, first of each ID kept. Not capped: K-brain enforces its own limit
 * (which also counts entries this version cannot see).
 */
export function rolesFromWire(input: unknown): Role[] {
  return readRoles(input, true);
}

/** Flat objects compared by content, key order aside (avatar, model). */
function sameJson(left: object | undefined, right: object | undefined): boolean {
  const text = (value: object | undefined) =>
    value === undefined ? "" : JSON.stringify(value, Object.keys(value).sort());
  return text(left) === text(right);
}

function roleToWire(role: Role): RoleWire {
  const original = wireOriginals.get(role.id);
  const read = original ? readRole(original) : undefined;
  // Unknown top-level fields stay; the known ones are set below.
  const { avatar: _a, model: _m, access: _x, ...rest } = original ?? {};
  const wire: Record<string, unknown> = {
    ...rest,
    id: role.id,
    name: role.name,
    description: role.description,
    prompt: role.prompt,
    enabled: role.enabled,
  };
  if (original?.avatar && read && sameJson(read.avatar, role.avatar)) wire.avatar = original.avatar;
  else if (role.avatar) wire.avatar = { glyph: role.avatar.glyph, color: role.avatar.color };
  if (original?.model && read && sameJson(read.model, role.model)) wire.model = original.model;
  else if (role.model) {
    wire.model = {
      provider: role.model.customProviderId,
      model: role.model.model,
      ...(role.model.reasoning ? { reasoning: role.model.reasoning } : {}),
    };
  }
  const access = typeof original?.access === "string" ? original.access.trim() : "";
  if (access && access !== "default" && read?.access === role.access) wire.access = access;
  else if (role.access === "readonly") wire.access = "readonly";
  return wire as RoleWire;
}

export function rolesToWire(roles: readonly Role[]): RoleWire[] {
  return roles.map(roleToWire);
}

/**
 * The settings' role fields: the table, its revision only when the backend has roles, and
 * roleDispatch only when it can also open child sessions with a role.
 */
export function normalizeRoleSettings(
  input: Partial<AppSettings>,
): Pick<AppSettings, "roles" | "rolesRevision" | "roleDispatch"> {
  const revision = input.rolesRevision;
  const hasRevision =
    typeof revision === "number" && Number.isSafeInteger(revision) && revision >= 0;
  return {
    roles: readRoles(input.roles, false),
    ...(hasRevision ? { rolesRevision: revision } : {}),
    ...(hasRevision && input.roleDispatch === true ? { roleDispatch: true } : {}),
  };
}

export function updateRoles(prev: AppSettings, roles: readonly Role[]): AppSettings {
  return { ...prev, roles: readRoles(roles, false) };
}

/**
 * A refused role save explained when K-brain names its role limit: the limit also counts
 * entries this version does not show, so the list may hold fewer roles than the limit. Other
 * errors (and K-brain's own text) pass through unchanged.
 */
export function explainRoleSaveError(text: string, translate: (key: string) => string): string {
  return /at most \d+ roles/i.test(text)
    ? translate("roles.limitReached").replace("{reason}", text)
    : text;
}

type RoleFieldProblem = "name" | "description" | "prompt" | "glyph" | "model";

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
