// A role's avatar: one glyph on a round preset-color background. The colors are the palette
// classes the mention chips use, with a light and a dark text shade each, so all eight read in
// both themes. Without an avatar the role shows the first letter of its name on gray.

import { roleDisplayText, roleGlyph } from "../../lib/settings/roles";
import type { RoleAvatarColor, RoleAvatar as RoleAvatarValue } from "../../lib/settings/types";
import { cn } from "../../lib/shared/utils";

const COLOR_CLASSES: Record<RoleAvatarColor, string> = {
  gray: "bg-zinc-500/15 text-zinc-700 dark:text-zinc-300",
  red: "bg-red-500/15 text-red-700 dark:text-red-300",
  orange: "bg-orange-500/15 text-orange-700 dark:text-orange-300",
  yellow: "bg-yellow-500/20 text-yellow-800 dark:text-yellow-200",
  green: "bg-green-500/15 text-green-700 dark:text-green-300",
  teal: "bg-teal-500/15 text-teal-700 dark:text-teal-300",
  blue: "bg-blue-500/15 text-blue-700 dark:text-blue-300",
  purple: "bg-purple-500/15 text-purple-700 dark:text-purple-300",
};

const SIZE_CLASSES = {
  sm: "size-4 text-[10px]",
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
