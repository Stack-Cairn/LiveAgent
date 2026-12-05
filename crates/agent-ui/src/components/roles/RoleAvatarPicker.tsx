// Picks a role's avatar on one of the eight preset colors: a Kubai Icons icon when the backend
// stores icons (role_avatar_icons), or one of 24 preset emoji; a switch shows one of the two
// lists at a time. An icon avatar keeps the name's
// initial as its glyph, for clients that cannot show the icon. "No avatar" clears it; the role
// then shows its name's initial. The icon list loads only while this picker is shown.

import "@liveagent/ui/i18n/namespaces/roles";
import { type ComponentType, lazy, Suspense, useState } from "react";
import { useLocale } from "../../i18n/index";
import { ROLE_AVATAR_COLORS, roleIconGlyph } from "../../lib/settings/roles";
import type { RoleAvatar as RoleAvatarValue } from "../../lib/settings/types";
import { cn } from "../../lib/shared/utils";
import { Check } from "../IconSet";
import { ROLE_AVATAR_COLOR_CLASSES, RoleAvatar, roleIconColor } from "./RoleAvatar";

type IconPickerProps = { selected?: string; color: string; onPick: (icon: string) => void };

function IconPickerUnavailable() {
  const { t } = useLocale();
  return <p className="text-xs text-muted-foreground">{t("roles.form.iconLoadFailed")}</p>;
}

const RoleAvatarIconPicker = lazy<ComponentType<IconPickerProps>>(() =>
  import("./RoleAvatarIconPicker").catch(() => ({ default: IconPickerUnavailable })),
);

const PRESET_GLYPHS = [
  "🧐",
  "🛠️",
  "🧪",
  "📝",
  "🔍",
  "🎨",
  "🧭",
  "📊",
  "🛡️",
  "🚀",
  "💡",
  "🧠",
  "📚",
  "🗂️",
  "⚙️",
  "🐞",
  "🤝",
  "🎯",
  "🧩",
  "📣",
  "🔧",
  "🌐",
  "🗣️",
  "✅",
];

export function RoleAvatarPicker(props: {
  name: string;
  value?: RoleAvatarValue;
  onChange: (value: RoleAvatarValue | undefined) => void;
  /** The backend stores avatar icons (role_avatar_icons): the icon picker is offered. */
  icons?: boolean;
}) {
  const { name, value, onChange, icons = false } = props;
  const { t } = useLocale();
  const color = value?.color ?? "gray";
  const emoji = value && !value.icon ? value.glyph : undefined;
  // Which list is shown: it opens on the kind the avatar already is, icons when there is none.
  const [mode, setMode] = useState<"icon" | "emoji">(icons && !emoji ? "icon" : "emoji");
  const showIcons = icons && mode === "icon";
  // Icons are colored, so the first pick starts on blue, not on the gray of "no avatar".
  const iconColor = value ? color : "blue";
  return (
    <div className="space-y-3" data-role-avatar-picker="">
      <div className="flex flex-wrap items-center gap-3">
        <RoleAvatar name={name || "?"} avatar={value} size="lg" />
        <button
          type="button"
          onClick={() => onChange(undefined)}
          aria-pressed={!value}
          className={cn(
            "rounded-md border px-2 py-1 text-xs transition-colors",
            value ? "border-border text-muted-foreground hover:text-foreground" : "border-primary",
          )}
        >
          {t("roles.form.avatarNone")}
        </button>
      </div>
      {icons ? (
        <div className="inline-flex rounded-md border border-border p-0.5">
          {(["icon", "emoji"] as const).map((item) => (
            <button
              key={item}
              type="button"
              data-role-avatar-mode={item}
              aria-pressed={mode === item}
              onClick={() => setMode(item)}
              className={cn(
                "rounded-sm px-2.5 py-1 text-xs transition-colors",
                mode === item
                  ? "bg-muted text-foreground"
                  : "text-muted-foreground hover:text-foreground",
              )}
            >
              {t(item === "icon" ? "roles.form.icon" : "roles.form.emoji")}
            </button>
          ))}
        </div>
      ) : null}
      {showIcons ? (
        <div>
          <Suspense
            fallback={
              <p className="text-xs text-muted-foreground">{t("roles.form.iconLoading")}</p>
            }
          >
            <RoleAvatarIconPicker
              selected={value?.icon}
              color={roleIconColor(iconColor)}
              onPick={(icon) => onChange({ glyph: roleIconGlyph(name), color: iconColor, icon })}
            />
          </Suspense>
        </div>
      ) : (
        <div className="flex flex-wrap gap-1.5">
          {PRESET_GLYPHS.map((glyph) => (
            <button
              key={glyph}
              type="button"
              aria-label={glyph}
              aria-pressed={emoji === glyph}
              onClick={() => onChange({ glyph, color })}
              className={cn(
                "flex size-8 items-center justify-center rounded-md border text-base transition-colors",
                emoji === glyph ? "border-primary bg-muted" : "border-transparent hover:bg-muted",
              )}
            >
              {glyph}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs text-muted-foreground">{t("roles.form.color")}</span>
        {ROLE_AVATAR_COLORS.map((item) => (
          <button
            key={item}
            type="button"
            title={t(`roles.color.${item}`)}
            aria-label={t(`roles.color.${item}`)}
            aria-pressed={color === item}
            disabled={!value}
            onClick={() => value && onChange({ ...value, color: item })}
            className={cn(
              "flex size-6 items-center justify-center rounded-full ring-offset-1 ring-offset-background transition disabled:opacity-40",
              ROLE_AVATAR_COLOR_CLASSES[item],
              color === item && value ? "ring-2 ring-primary" : "",
            )}
          >
            {color === item && value ? <Check className="size-3" /> : null}
          </button>
        ))}
      </div>
    </div>
  );
}
