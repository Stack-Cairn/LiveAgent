// Role mentions in the composer (K-brain agent_roles): the @ menu's role category and rows, the
// role chip and its draft segment. Naming a role lets the model open a child session for it
// without asking, so only a role picked from the menu names it. Chips this module did not create
// (a native paste of copied HTML, a clone the browser re-inserts) turn into plain "@name" text;
// copied chips paste as text; a chip whose role is no longer offered stays but is marked as not
// taking effect, and the send path leaves it out of referenced_roles. The token in the message
// text is display only: referenced_roles is built from the chips, never from the text.

import "@liveagent/ui/i18n/namespaces/roles";
import { type RefObject, useEffect } from "react";
import {
  createRoleMentionReference,
  MAX_ROLE_MENTIONS,
  type RoleMentionReference,
} from "../../lib/chat/mentionReferences";
import { roleGlyph } from "../../lib/settings/roles";
import type { RoleAvatar } from "../../lib/settings/types";
import { ROLE_AVATAR_COLOR_CLASSES } from "../roles/RoleAvatar";
import type {
  MentionComposerDraftSegment,
  MentionComposerRole,
  MentionSuggestion,
} from "./MentionComposerModel";
import { mentionChipClassName } from "./mentionChipStyles";

export const ROLE_MENTION_ID_ATTR = "data-role-mention-id";
const ROLE_MENTION_NAME_ATTR = "data-role-mention-name";
const ROLE_MENTION_INVALID_ATTR = "data-role-mention-invalid";
const ROLE_MENTION_AVATAR_ATTR = "data-role-mention-avatar";
const INVALID_CLASSES = ["line-through", "opacity-60"];

/** No roles to name: the composer's default, one array so effects do not rerun. */
export const NO_MENTION_ROLES: readonly MentionComposerRole[] = [];

/** Chips made from a menu pick or from the composer's own draft; nothing else names a role. */
const pickedChips = new WeakSet<HTMLElement>();

type Translate = (key: string) => string;

function chipName(chip: HTMLElement) {
  return chip.getAttribute(ROLE_MENTION_NAME_ATTR) || chip.getAttribute(ROLE_MENTION_ID_ATTR) || "";
}

function paintAvatar(chip: HTMLElement, name: string, avatar?: RoleAvatar) {
  const element = chip.querySelector<HTMLElement>(`[${ROLE_MENTION_AVATAR_ATTR}]`);
  if (!element) return;
  const color = avatar?.color ?? "gray";
  const className = `inline-flex size-3.5 shrink-0 select-none items-center justify-center self-center overflow-hidden rounded-full text-[9px] leading-none ${ROLE_AVATAR_COLOR_CLASSES[color]}`;
  const glyph = (avatar && roleGlyph(avatar.glyph)) || roleGlyph(name).toUpperCase();
  if (element.className !== className) element.className = className;
  if (element.textContent !== glyph) element.textContent = glyph;
}

/** A role chip; a picked role or one restored from the composer's own draft. */
export function createRoleMentionChip(input: RoleMentionReference): HTMLElement | null {
  const role = createRoleMentionReference(input);
  if (!role) return null;
  const chip = document.createElement("span");
  chip.setAttribute(ROLE_MENTION_ID_ATTR, role.id);
  chip.setAttribute(ROLE_MENTION_NAME_ATTR, role.name);
  chip.contentEditable = "false";
  // The editor does not wrap chips: cut to the line, the full name stays in the title.
  chip.className = `${mentionChipClassName("role", { selectable: false })} max-w-[calc(100%_-_0.5rem)]`;
  chip.title = role.name;
  chip.setAttribute("aria-label", `@${role.name}`);
  const avatar = document.createElement("span");
  avatar.setAttribute(ROLE_MENTION_AVATAR_ATTR, "");
  avatar.setAttribute("aria-hidden", "true");
  const label = document.createElement("span");
  label.className = "min-w-0 truncate";
  label.textContent = `@${role.name}`;
  chip.append(avatar, label);
  paintAvatar(chip, role.name);
  pickedChips.add(chip);
  return chip;
}

/** IDs of the roles the editor's picked chips name. */
function pickedRoleMentionIds(root: ParentNode | null): string[] {
  if (!root) return [];
  return [...root.querySelectorAll<HTMLElement>(`[${ROLE_MENTION_ID_ATTR}]`)]
    .filter((chip) => pickedChips.has(chip))
    .map((chip) => chip.getAttribute(ROLE_MENTION_ID_ATTR) ?? "")
    .filter(Boolean);
}

/** The chip for a menu pick; null when the role is already named or the limit is reached. */
export function roleMentionChipFor(editor: HTMLElement | null, role: MentionComposerRole) {
  const named = pickedRoleMentionIds(editor);
  if (!editor || named.includes(role.id) || named.length >= MAX_ROLE_MENTIONS) return null;
  const chip = createRoleMentionChip(role);
  if (chip) paintAvatar(chip, role.name, role.avatar);
  return chip;
}

/** A role chip as a draft segment: a picked chip names the role, any other is "@name" text. */
export function roleMentionSegment(el: HTMLElement): MentionComposerDraftSegment {
  const role = pickedChips.has(el)
    ? createRoleMentionReference({ id: el.getAttribute(ROLE_MENTION_ID_ATTR), name: chipName(el) })
    : null;
  return role ? { type: "roleMention", role } : { type: "text", text: `@${chipName(el)}` };
}

/** A copied role chip pastes as its "@name" text: a paste never names a role. */
export function roleMentionClipboardSegment(
  segment: Record<string, unknown>,
): MentionComposerDraftSegment | null {
  const raw = segment.role as { id?: unknown; name?: unknown } | null | undefined;
  const role = raw && typeof raw === "object" ? createRoleMentionReference(raw) : null;
  return role ? { type: "text", text: `@${role.name}` } : null;
}

/** The picked role IDs as one string, so the menu's memo sees chip changes. */
export function roleMentionsKey(root: ParentNode | null) {
  return pickedRoleMentionIds(root).sort().join("\n");
}

function namedCount(key: string) {
  return key ? key.split("\n").length : 0;
}

/** The root menu's role category; first, and only when there are roles to name. */
export function roleMentionCategories(roles: readonly MentionComposerRole[]): MentionSuggestion[] {
  return roles.length > 0 ? [{ type: "category", category: "roles" }] : [];
}

export function roleMentionCategoryText(t: Translate) {
  return `${t("roles.mention.category")} ${t("roles.mention.categoryHint")}`;
}

/**
 * Role rows matching the query (name and duties), without roles already named. At the root
 * level only a typed query lists roles, ahead of the categories; at the limit nothing is offered.
 */
export function roleMentionSuggestions(
  roles: readonly MentionComposerRole[],
  query: string,
  namedKey: string,
  root: boolean,
): MentionSuggestion[] {
  if ((root && !query) || namedCount(namedKey) >= MAX_ROLE_MENTIONS) return [];
  const named = new Set(namedKey ? namedKey.split("\n") : []);
  return roles
    .filter(
      (role) =>
        !named.has(role.id) &&
        (!query || `${role.name}\n${role.description}`.toLowerCase().includes(query)),
    )
    .map((role) => ({ type: "role" as const, role }));
}

/** Why the role menu is empty: the limit, or nothing matches. */
export function roleMentionEmptyLabel(t: Translate, namedKey: string) {
  return namedCount(namedKey) >= MAX_ROLE_MENTIONS
    ? t("roles.mention.limit").replace("{count}", String(MAX_ROLE_MENTIONS))
    : t("roles.mention.noMatching");
}

function syncChip(chip: HTMLElement, role: MentionComposerRole | undefined, t: Translate) {
  if (role && chip.getAttribute(ROLE_MENTION_NAME_ATTR) !== role.name) {
    chip.setAttribute(ROLE_MENTION_NAME_ATTR, role.name);
    chip.setAttribute("aria-label", `@${role.name}`);
    const label = chip.lastElementChild;
    if (label && label.textContent !== `@${role.name}`) label.textContent = `@${role.name}`;
  }
  const name = chipName(chip);
  paintAvatar(chip, name, role?.avatar);
  const title = t(role ? "roles.mention.chipHint" : "roles.mention.invalid").replace(
    "{name}",
    name,
  );
  if (chip.title !== title) chip.title = title;
  if (chip.hasAttribute(ROLE_MENTION_INVALID_ATTR) === !role) return;
  chip.toggleAttribute(ROLE_MENTION_INVALID_ATTR, !role);
  for (const className of INVALID_CLASSES) chip.classList.toggle(className, !role);
}

/**
 * Keeps the editor's role chips honest: a chip the menu did not make becomes "@name" text, a
 * renamed role shows its new name and avatar, and a chip whose role is not offered any more
 * (deleted, disabled, no capability, a session that cannot open child sessions) is marked as
 * not taking effect.
 */
export function useRoleMentionChips(
  editorRef: RefObject<HTMLElement | null>,
  roles: readonly MentionComposerRole[],
  t: Translate,
) {
  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const byId = new Map(roles.map((role) => [role.id, role]));
    const sync = () => {
      for (const chip of editor.querySelectorAll<HTMLElement>(`[${ROLE_MENTION_ID_ATTR}]`)) {
        if (pickedChips.has(chip)) {
          syncChip(chip, byId.get(chip.getAttribute(ROLE_MENTION_ID_ATTR) ?? ""), t);
        } else {
          chip.replaceWith(document.createTextNode(`@${chipName(chip)}`));
        }
      }
    };
    sync();
    const observer = new MutationObserver(sync);
    observer.observe(editor, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [editorRef, roles, t]);
}
