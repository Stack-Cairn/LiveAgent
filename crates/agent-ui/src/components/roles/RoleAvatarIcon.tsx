// A role avatar's Kubai Icons icon (the layered, colored style), by name. Loaded on demand by
// RoleAvatar (React.lazy), so the icon runtime stays out of the startup bundle; each icon of the
// set in roleIconSet.ts is a chunk of its own. Until the icon arrives, or when the name is not
// in the set, the fallback (the avatar's glyph) shows. The library derives every tone of the
// icon from one accent color: the avatar's role color.

import type { KubaiIconComponent } from "kubai-icons-react";
import { type ReactNode, useEffect, useState } from "react";
import { loadRoleIcon } from "./roleIconSet";

export type RoleAvatarIconProps = {
  name: string;
  size: number;
  /** The accent color, any CSS color. */
  color: string;
  fallback: ReactNode;
  /** What plays the hover motion. Avatars sit in lists and headers, not on controls: none. */
  trigger?: "hover" | "parent" | "none";
};

export default function RoleAvatarIcon(props: RoleAvatarIconProps) {
  const { name, size, color, fallback, trigger = "none" } = props;
  const [loaded, setLoaded] = useState<{ name: string; Icon: KubaiIconComponent } | null>(null);
  useEffect(() => {
    let live = true;
    loadRoleIcon(name).then(
      (Icon) => {
        if (live) setLoaded(Icon ? { name, Icon } : null);
      },
      () => {
        if (live) setLoaded(null);
      },
    );
    return () => {
      live = false;
    };
  }, [name]);
  // A stale icon never shows under a new name.
  if (!loaded || loaded.name !== name) return fallback;
  return <loaded.Icon size={size} color={color} trigger={trigger} />;
}
