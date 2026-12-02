// A role's avatar: one glyph on a round preset-color background. The colors are the role tokens
// (tokens.css, --role-*), with a light and a dark text shade each, so all eight read in both
// themes. Without an avatar the role shows the first letter of its name on gray.

import { roleDisplayText, roleGlyph } from "../../lib/settings/roles";
import type { RoleAvatarColor, RoleAvatar as RoleAvatarValue } from "../../lib/settings/types";
import { cn } from "../../lib/shared/utils";

const COLOR_CLASSES: Record<RoleAvatarColor, string> = {
  gray: "bg-role-gray/15 text-role-gray-foreground",
  red: "bg-role-red/15 text-role-red-foreground",
  orange: "bg-role-orange/15 text-role-orange-foreground",
  yellow: "bg-role-yellow/20 text-role-yellow-foreground",
  green: "bg-role-green/15 text-role-green-foreground",
  teal: "bg-role-teal/15 text-role-teal-foreground",
  blue: "bg-role-blue/15 text-role-blue-foreground",
  purple: "bg-role-purple/15 text-role-purple-foreground",
};

/** The full hue of each color, for an accent such as the role card's lanyard strip. */
export const ROLE_ACCENT_CLASSES: Record<RoleAvatarColor, string> = {
  gray: "bg-role-gray",
  red: "bg-role-red",
  orange: "bg-role-orange",
  yellow: "bg-role-yellow",
  green: "bg-role-green",
  teal: "bg-role-teal",
  blue: "bg-role-blue",
  purple: "bg-role-purple",
};

const SIZE_CLASSES = {
  sm: "size-4 text-tiny",
  md: "size-6 text-xs",
  lg: "size-10 text-lg",
} as const;

export function RoleAvatar(props: {
  name: string;
  avatar?: RoleAvatarValue;
  size?: keyof typeof SIZE_CLASSES;
  /** Hover text; defaults to the role's name. Pass "" when a parent already names it. */
  title?: string;
  className?: string;
}) {
  const { avatar, size = "md", className } = props;
  const name = roleDisplayText(props.name);
  const glyph = (avatar && roleGlyph(avatar.glyph)) || roleGlyph(name).toUpperCase();
  const title = props.title ?? name;
  return (
    <span
      role="img"
      aria-label={name}
      title={title || undefined}
      data-role-avatar={avatar?.color ?? "gray"}
      className={cn(
        "inline-flex shrink-0 select-none items-center justify-center overflow-hidden rounded-full leading-none",
        COLOR_CLASSES[avatar?.color ?? "gray"],
        SIZE_CLASSES[size],
        className,
      )}
    >
      {glyph}
    </span>
  );
}

export const ROLE_AVATAR_COLOR_CLASSES = COLOR_CLASSES;
