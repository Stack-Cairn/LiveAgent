// A role avatar's Kubai Icons icon (the layered, colored style), by name. Loaded on demand by RoleAvatar (React.lazy),
// so the icon runtime and its name table stay out of the startup bundle; each icon is a chunk
// of its own. Until the icon arrives, or when the name is unknown, the fallback (the avatar's
// glyph) shows. The library derives every tone of the icon from one accent color: the avatar's
// role color.

import { DynamicIcon } from "kubai-icons-react/dynamic";
import type { ReactNode } from "react";

export type RoleAvatarIconProps = {
  name: string;
  size: number;
  /** The accent color, any CSS color. */
  color: string;
  fallback: ReactNode;
};

export default function RoleAvatarIcon(props: RoleAvatarIconProps) {
  const { name, size, color, fallback } = props;
  // No hover motion: avatars sit in lists and headers, not on controls.
  return (
    <DynamicIcon name={name} size={size} color={color} trigger="none" fallback={fallback} />
  );
}
