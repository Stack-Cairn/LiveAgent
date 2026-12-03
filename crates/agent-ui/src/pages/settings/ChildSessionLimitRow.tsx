// System settings row: how many child sessions the model may have running before a new
// StartSession asks first. Shown only when K-brain can start child sessions itself
// (capability model_child_sessions).

import "@liveagent/ui/i18n/namespaces/childSessions";
import { updateSystem } from "@liveagent/app/lib/settings";
import type { SettingsSectionProps } from "@liveagent/app/pages/settings/types";
import { Input } from "@liveagent/ui/components/ui/input";
import { useLocale } from "@liveagent/ui/i18n/index";
import { normalizeChildSessionLimit } from "@liveagent/ui/lib/settings/normalizers";
import { SettingsRow } from "@liveagent/ui/pages/settings/shared";
import { useEffect, useState } from "react";

export function ChildSessionLimitRow(props: SettingsSectionProps) {
  const { settings, setSettings } = props;
  const { t } = useLocale();
  const limit = normalizeChildSessionLimit(settings.system.childSessionLimit);
  const [draft, setDraft] = useState(String(limit));
  useEffect(() => setDraft(String(limit)), [limit]);
  const commit = () => {
    const next = normalizeChildSessionLimit(draft.trim() || limit);
    setDraft(String(next));
    if (next !== limit) setSettings((prev) => updateSystem(prev, { childSessionLimit: next }));
  };
  return (
    <SettingsRow
      data-settings-anchor="child-session-limit"
      title={t("chat.childSessions.limit.title")}
      description={t("chat.childSessions.limit.description")}
      control={
        <Input
          type="number"
          inputMode="numeric"
          min={1}
          max={20}
          step={1}
          value={draft}
          aria-label={t("chat.childSessions.limit.title")}
          onChange={(event) => setDraft(event.target.value)}
          onBlur={commit}
          onKeyDown={(event) => {
            if (event.key === "Enter") commit();
          }}
          className="w-20 text-right tabular-nums"
        />
      }
    />
  );
}
