// Picks a role's avatar: one of 24 preset emoji or a typed emoji / one or two characters, on one
// of the eight preset colors. "No avatar" clears it; the role then shows its name's initial.

import "@liveagent/ui/i18n/namespaces/roles";
import { useLocale } from "../../i18n/index";
import { ROLE_AVATAR_COLORS } from "../../lib/settings/roles";
import type { RoleAvatar as RoleAvatarValue } from "../../lib/settings/types";
import { cn } from "../../lib/shared/utils";
import { Check } from "../IconSet";
import { Input } from "../ui/input";
import { ROLE_AVATAR_COLOR_CLASSES, RoleAvatar } from "./RoleAvatar";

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
}) {
  const { name, value, onChange } = props;
  const { t } = useLocale();
  const color = value?.color ?? "gray";
  const pick = (glyph: string) => onChange(glyph ? { glyph, color } : undefined);
  return (
    <div className="space-y-3" data-role-avatar-picker="">
      <div className="flex flex-wrap items-center gap-3">
        <RoleAvatar name={name || "?"} avatar={value} size="lg" />
        <Input
          variant="plain"
          aria-label={t("roles.form.glyph")}
          className="w-40"
          value={value?.glyph ?? ""}
          placeholder={t("roles.form.glyphPlaceholder")}
          onChange={(event) => pick(event.currentTarget.value)}
        />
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
      <div className="flex flex-wrap gap-1.5">
        {PRESET_GLYPHS.map((glyph) => (
          <button
            key={glyph}
            type="button"
            aria-label={glyph}
            aria-pressed={value?.glyph === glyph}
            onClick={() => pick(glyph)}
            className={cn(
              "flex size-8 items-center justify-center rounded-md border text-base transition-colors",
              value?.glyph === glyph
                ? "border-primary bg-muted"
                : "border-transparent hover:bg-muted",
            )}
          >
            {glyph}
          </button>
        ))}
      </div>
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
            onClick={() => value && onChange({ glyph: value.glyph, color: item })}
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
