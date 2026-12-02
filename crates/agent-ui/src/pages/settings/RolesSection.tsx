// Settings → Roles (K-brain session_roles): the role table with each role's avatar, name,
// duties, model, read-only mark and enable switch; new, edit and delete. Several roles can be
// enabled at once. The table is saved to K-brain whole, against the revision it was read at;
// sessions keep the role snapshot they were created with, so edits and deletes here do not
// change them.

import "@liveagent/ui/i18n/namespaces/roles";
import { useMemo, useState } from "react";
import { Plus, SquarePen, Trash2 } from "../../components/IconSet";
import { RoleAvatar } from "../../components/roles/RoleAvatar";
import { SettingsSection } from "../../components/settings/SettingsLayout";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { ConfirmActionPopover } from "../../components/ui/confirm-action-popover";
import { EmptyState } from "../../components/ui/empty-state";
import { IconButton } from "../../components/ui/icon-button";
import { useLocale } from "../../i18n/index";
import { buildModelOptions } from "../../lib/models/modelOptions";
import { toModelValue } from "../../lib/models/modelValue";
import { ROLE_LIMITS, roleDisplayText, updateRoles } from "../../lib/settings/roles";
import type { AppSettings, Role } from "../../lib/settings/types";
import { createUuid } from "../../lib/shared/id";
import { type RoleFormData, RoleModal } from "./RoleModal";
import { AgentActivationSwitch } from "./shared";

export function RolesSection(props: {
  settings: AppSettings;
  setSettings: (updater: (prev: AppSettings) => AppSettings) => void;
}) {
  const { settings, setSettings } = props;
  const { t } = useLocale();
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const roles = settings.roles;
  const modelOptions = useMemo(
    () =>
      buildModelOptions(settings).map((option) => ({
        value: option.value,
        label: option.label,
        providerName: option.providerName,
        providerId: option.providerId,
        providerType: option.providerType,
      })),
    [settings],
  );
  const modelLabel = (role: Role) => {
    if (!role.model) return t("roles.section.currentModel");
    const value = toModelValue(role.model.customProviderId, role.model.model);
    return modelOptions.find((option) => option.value === value)?.label ?? role.model.model;
  };
  const enabledCount = roles.filter((role) => role.enabled).length;

  function save(data: RoleFormData) {
    const target = editing;
    setSettings((prev) => {
      if (target && target !== "new") {
        return updateRoles(
          prev,
          prev.roles.map((role) =>
            role.id === target.id ? { id: role.id, enabled: role.enabled, ...data } : role,
          ),
        );
      }
      return updateRoles(prev, [
        ...prev.roles,
        { id: `role-${createUuid()}`, enabled: true, ...data },
      ]);
    });
  }

  function remove(id: string) {
    setSettings((prev) =>
      updateRoles(
        prev,
        prev.roles.filter((role) => role.id !== id),
      ),
    );
  }

  function toggle(id: string) {
    setSettings((prev) =>
      updateRoles(
        prev,
        prev.roles.map((role) => (role.id === id ? { ...role, enabled: !role.enabled } : role)),
      ),
    );
  }

  const atLimit = roles.length >= ROLE_LIMITS.roles;
  return (
    <>
      <SettingsSection
        data-settings-anchor="roles-list"
        title={t("roles.section.title")}
        description={t("roles.section.description")}
        actions={
          <>
            <Badge variant="muted" size="compact" className="h-5 px-2 tabular-nums">
              {t("roles.section.count").replace("{count}", String(roles.length))}
            </Badge>
            <Button
              size="sm"
              className="gap-1.5"
              disabled={atLimit}
              title={
                atLimit
                  ? t("roles.section.limit").replace("{count}", String(ROLE_LIMITS.roles))
                  : undefined
              }
              onClick={() => setEditing("new")}
            >
              <Plus className="size-3.5" />
              {t("roles.section.add")}
            </Button>
          </>
        }
      >
        {roles.length === 0 ? (
          <EmptyState variant="settings">
            <div className="space-y-1.5">
              <p className="text-sm font-medium text-foreground">{t("roles.section.empty")}</p>
              <p className="mx-auto max-w-xs text-xs leading-relaxed text-muted-foreground">
                {t("roles.section.emptyHint")}
              </p>
            </div>
          </EmptyState>
        ) : (
          <div className="space-y-2" data-roles-enabled={enabledCount}>
            {roles.map((role) => {
              const name = roleDisplayText(role.name);
              return (
                <div key={role.id} data-role-row={role.id} className="rounded-xl bg-settings-tile">
                  <div className="settings-card-row flex items-center gap-3 px-4 py-3">
                    <RoleAvatar name={name} avatar={role.avatar} size="md" title="" />
                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                        <span className="break-words text-sm font-medium">{name}</span>
                        {role.access === "readonly" ? (
                          <Badge size="compact" variant="muted">
                            {t("roles.section.readonly")}
                          </Badge>
                        ) : null}
                      </div>
                      {role.description ? (
                        <p
                          className="mt-1 line-clamp-2 break-words text-xs leading-relaxed text-muted-foreground"
                          title={role.description}
                        >
                          {role.description}
                        </p>
                      ) : null}
                      <p className="mt-1 break-all text-xs text-muted-foreground">
                        {modelLabel(role)}
                      </p>
                    </div>
                    <div className="settings-card-actions flex items-center gap-1.5">
                      <AgentActivationSwitch
                        checked={role.enabled}
                        title={
                          role.enabled ? t("roles.section.disable") : t("roles.section.enable")
                        }
                        onToggle={() => toggle(role.id)}
                      />
                      <IconButton onClick={() => setEditing(role)} label={t("roles.section.edit")}>
                        <SquarePen className="size-3.5" />
                      </IconButton>
                      <ConfirmActionPopover
                        title={t("roles.delete.title").replace("{name}", name)}
                        description={t("roles.delete.body")}
                        confirmLabel={t("roles.delete.confirm")}
                        tone="destructive"
                        onConfirm={() => remove(role.id)}
                      >
                        {(open) => (
                          <IconButton
                            tone="destructive"
                            onClick={open}
                            label={t("roles.section.delete")}
                          >
                            <Trash2 className="size-3.5" />
                          </IconButton>
                        )}
                      </ConfirmActionPopover>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </SettingsSection>
      {editing ? (
        <RoleModal
          initialData={editing === "new" ? undefined : editing}
          modelOptions={modelOptions}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </>
  );
}
