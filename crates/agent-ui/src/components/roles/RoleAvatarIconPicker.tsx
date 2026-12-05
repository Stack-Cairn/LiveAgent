// The icon part of the role avatar picker (K-brain role_avatar_icons): Kubai Icons' layered icons,
// searched by name, keyword or category label and filtered by category. Loaded on demand by
// RoleAvatarPicker together with the icon list, so neither is in the startup bundle. The grid
// mounts at most a page of icons at a time; each icon loads as its own chunk.

import "@liveagent/ui/i18n/namespaces/roles";
import categories from "kubai-icons/categories.json";
import allIcons from "kubai-icons/icons.json";
import { DynamicIcon } from "kubai-icons-react/dynamic";
import { useDeferredValue, useMemo, useState } from "react";
import { useLocale } from "../../i18n/index";
import { cn } from "../../lib/shared/utils";
import { Input } from "../ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "../ui/select";

type IconEntry = { name: string; category: string; tags: string[] };

const ICONS: readonly IconEntry[] = allIcons as IconEntry[];
/** Icons mounted per page of results; "show more" adds another page. */
const PAGE_SIZE = 96;
// Radix SelectItem rejects an empty value.
const ALL_CATEGORIES = "__all__";

/** The library's category order, limited to categories that have icons. */
const CATEGORY_IDS = (categories as { id: string; en: string }[])
  .map((category) => category.id)
  .filter((id) => ICONS.some((icon) => icon.category === id));

export default function RoleAvatarIconPicker(props: {
  selected?: string;
  /** The accent color the icons are drawn in, any CSS color. */
  color: string;
  onPick: (icon: string) => void;
}) {
  const { selected, color, onPick } = props;
  const { t } = useLocale();
  const [query, setQuery] = useState("");
  const [category, setCategory] = useState(ALL_CATEGORIES);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const search = useDeferredValue(query.trim().toLowerCase());

  const categoryLabel = useMemo(() => {
    const labels = new Map<string, string>();
    for (const item of categories as { id: string; en: string }[]) {
      const key = `roles.iconCategory.${item.id}`;
      const text = t(key);
      labels.set(item.id, text && text !== key ? text : item.en);
    }
    return (id: string) => labels.get(id) ?? id;
  }, [t]);

  const results = useMemo(() => {
    const words = search.split(/\s+/).filter(Boolean);
    return ICONS.filter((icon) => {
      if (category !== ALL_CATEGORIES && icon.category !== category) return false;
      if (words.length === 0) return true;
      const text = [icon.name, ...icon.tags, icon.category, categoryLabel(icon.category)]
        .join(" ")
        .toLowerCase();
      return words.every((word) => text.includes(word));
    });
  }, [search, category, categoryLabel]);
  const shown = results.slice(0, limit);

  return (
    <div className="space-y-2" data-role-avatar-icons="">
      <div className="flex flex-wrap items-center gap-2">
        <Input
          variant="plain"
          type="search"
          className="min-w-0 flex-1 basis-40"
          aria-label={t("roles.form.iconSearch")}
          placeholder={t("roles.form.iconSearch")}
          value={query}
          onChange={(event) => {
            setQuery(event.currentTarget.value);
            setLimit(PAGE_SIZE);
          }}
        />
        <Select
          value={category}
          onValueChange={(value) => {
            setCategory(value);
            setLimit(PAGE_SIZE);
          }}
        >
          <SelectTrigger className="h-8 w-40 shrink-0" aria-label={t("roles.form.iconCategory")}>
            <SelectValue>
              {category === ALL_CATEGORIES
                ? t("roles.form.iconCategoryAll")
                : categoryLabel(category)}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL_CATEGORIES}>{t("roles.form.iconCategoryAll")}</SelectItem>
            {CATEGORY_IDS.map((id) => (
              <SelectItem key={id} value={id}>
                {categoryLabel(id)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      {shown.length === 0 ? (
        <p className="py-4 text-center text-xs text-muted-foreground">
          {t("roles.form.iconEmpty")}
        </p>
      ) : (
        <div className="grid max-h-56 grid-cols-[repeat(auto-fill,minmax(2.25rem,1fr))] gap-1 overflow-y-auto rounded-md border border-border p-1">
          {shown.map((icon) => {
            const label = icon.name.replaceAll("-", " ");
            const active = selected === icon.name;
            return (
              <button
                key={icon.name}
                type="button"
                aria-label={label}
                title={label}
                aria-pressed={active}
                data-role-avatar-icon-option={icon.name}
                data-kubai-trigger=""
                onClick={() => onPick(icon.name)}
                className={cn(
                  "flex size-9 items-center justify-center rounded-md border text-foreground transition-colors",
                  active ? "border-primary bg-muted" : "border-transparent hover:bg-muted",
                )}
              >
                <DynamicIcon
                  name={icon.name}
                  size={22}
                  color={color}
                  trigger="parent"
                  fallback={<span className="size-5" />}
                />
              </button>
            );
          })}
        </div>
      )}
      {results.length > shown.length ? (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <span>
            {t("roles.form.iconCount")
              .replace("{count}", results.length.toLocaleString())
              .replace("{shown}", shown.length.toLocaleString())}
          </span>
          <button
            type="button"
            className="rounded-md px-1.5 py-0.5 text-foreground underline-offset-2 hover:underline"
            onClick={() => setLimit((value) => value + PAGE_SIZE)}
          >
            {t("roles.form.iconMore")}
          </button>
        </div>
      ) : null}
    </div>
  );
}
