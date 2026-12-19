import "@liveagent/ui/i18n/namespaces/settings";
import { Search, X } from "@liveagent/ui/components/IconSet";
import { Input } from "@liveagent/ui/components/ui/input";
import { cn } from "@liveagent/ui/lib/shared/utils";

/** The model search box of the provider form, with its clear button. */
export function ProviderModelSearch(props: {
  value: string;
  onChange: (value: string) => void;
  t: (key: string) => string;
}) {
  const { value, onChange, t } = props;
  return (
    <div className="relative min-w-40 flex-1 max-[720px]:basis-full">
      <Search className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input
        variant="plain"
        value={value}
        className="h-8 pl-9 pr-9 text-xs shadow-none"
        placeholder={t("settings.searchModels")}
        aria-label={t("settings.searchModels")}
        autoComplete="off"
        spellCheck={false}
        onChange={(event) => onChange(event.currentTarget.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && value) {
            event.stopPropagation();
            onChange("");
          }
        }}
      />
      {value ? (
        <button
          type="button"
          className={cn(
            "absolute right-0 top-0 flex size-8 items-center justify-center",
            "rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground",
          )}
          onClick={() => onChange("")}
          title={t("settings.clearModelSearch")}
          aria-label={t("settings.clearModelSearch")}
        >
          <X className="size-3.5" />
        </button>
      ) : null}
    </div>
  );
}
