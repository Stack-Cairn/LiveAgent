// The roles page (the "Roles" hub): every role as a card, with new, edit, enable / disable,
// delete, starting a conversation with a role, and adding the preset roles. It edits the same
// table as the settings' roles section, with the same form (RoleModal) and the same edit
// functions (lib/roles/roleEdits), so a change in one shows in the other at once. Saving goes
// through the host's settings save path (K-brain's role table, written one change at a time);
// the page shows which cards are being saved and, when the backend refuses a change, its reason
// once the table has been read back.

import "@liveagent/ui/i18n/namespaces/roles";
import "@liveagent/ui/i18n/namespaces/rolesPage";
import { useEffect, useState } from "react";
import { HubHeader } from "../../components/hub/HubChrome";
import { IdCard, MoreHorizontal, Plus, X } from "../../components/IconSet";
import { Badge } from "../../components/ui/badge";
import { Button } from "../../components/ui/button";
import { useConfirmDialog } from "../../components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "../../components/ui/dropdown-menu";
import { useLocale } from "../../i18n/index";
import { presetRoles } from "../../lib/roles/presetRoles";
import {
  addPresetRolesEdit,
  removeRoleEdit,
  saveRoleEdit,
  setRoleEnabledEdit,
} from "../../lib/roles/roleEdits";
import { ROLE_LIMITS, roleDisplayText } from "../../lib/settings/roles";
import { useSettingsSaveState } from "../../lib/settings/settingsSaveStatus";
import type { AppSettings, Role } from "../../lib/settings/types";
import { cn } from "../../lib/shared/utils";
import { type RoleFormData, RoleModal } from "../settings/RoleModal";
import { useRoleModels } from "../settings/useRoleModels";
import { RoleCard } from "./RoleCard";

type SettingsUpdater = (prev: AppSettings) => AppSettings;

/** Changes made here and not settled yet; `seenSaving` once the host reported the save. */
type PendingSave = { ids: string[]; presetIds?: string[]; seenSaving: boolean };

/**
 * The last change settled here, kept until a later state overturns it: the WebUI may hear of a
 * refusal (or the missing confirmation's arrival) only after it reported the save.
 */
type Settled = { presetIds?: string[]; outcome: "saved" | "unconfirmed" };

type Notice = { tone: "info" | "warning" | "error"; text: string };

export function RolesPage(props: {
  settings: AppSettings;
  setSettings: (updater: SettingsUpdater) => void;
  /** Opens a new conversation with the role picked; hosts without it hide the menu item. */
  onStartConversationWithRole?: (roleId: string) => void;
}) {
  const { settings, setSettings, onStartConversationWithRole } = props;
  const { t, locale } = useLocale();
  const { confirm, dialog } = useConfirmDialog();
  const { modelOptions, modelLabel } = useRoleModels(settings);
  const saveState = useSettingsSaveState();
  const [editing, setEditing] = useState<Role | "new" | null>(null);
  const [pending, setPending] = useState<PendingSave | null>(null);
  const [settled, setSettled] = useState<Settled | null>(null);
  const [notice, setNotice] = useState<Notice | null>(null);
  const roles = settings.roles;
  const supported = settings.rolesRevision !== undefined;
  const atLimit = roles.length >= ROLE_LIMITS.roles;
  // A failure the host marks as not carrying a role edit belongs to another setting.
  const roleFailure = saveState.status === "error" && saveState.roles !== false;

  // A change is settled once the host has reported its save and then finished it. A refused
  // save has already read the table back, so the cards show K-brain's table again.
  useEffect(() => {
    function settle(presetIds: string[] | undefined) {
      if (saveState.status === "error") {
        setSettled(null);
        setNotice({
          tone: "error",
          text: t("rolesPage.saveFailed").replace("{reason}", saveState.message),
        });
      } else if (saveState.status === "unconfirmed") {
        setSettled({ presetIds, outcome: "unconfirmed" });
        setNotice({ tone: "warning", text: t("rolesPage.saveUnconfirmed") });
      } else {
        setSettled({ presetIds, outcome: "saved" });
        // Counted in the table the backend confirmed.
        const added = presetIds ? roles.filter((role) => presetIds.includes(role.id)) : [];
        setNotice(
          added.length > 0
            ? {
                tone: "info",
                text: t("rolesPage.presetsAdded")
                  .replace("{count}", String(added.length))
                  .replace(
                    "{names}",
                    added
                      .map((role) => roleDisplayText(role.name))
                      .join(t("rolesPage.listSeparator")),
                  ),
              }
            : null,
        );
      }
    }
    if (!pending) {
      // A refusal or a confirmation reported after the change was settled overturns it.
      const confirmed = saveState.status === "saved" || saveState.status === "savedOnDevice";
      if (settled && (roleFailure || (settled.outcome === "unconfirmed" && confirmed))) {
        settle(settled.presetIds);
      }
      return;
    }
    if (saveState.status === "saving") {
      if (!pending.seenSaving) setPending({ ...pending, seenSaving: true });
      return;
    }
    if (!pending.seenSaving || saveState.status === "idle") return;
    if (saveState.status === "error" && !roleFailure) return;
    setPending(null);
    settle(pending.presetIds);
  }, [pending, roleFailure, roles, saveState, settled, t]);

  /** The cards of `ids` show their change saving until the host's save settles. */
  function track(ids: string[], presetIds?: string[]) {
    setNotice(null);
    setSettled(null);
    setPending((current) => ({
      ids: [...(current?.ids ?? []), ...ids],
      presetIds: presetIds ?? current?.presetIds,
      seenSaving: current?.seenSaving ?? false,
    }));
  }

  // The host runs the updater at once against its latest settings, so quick changes in a row
  // compose; an edit that changes nothing is not tracked (the host saves nothing for it).
  function apply(ids: string[], edit: SettingsUpdater) {
    let changed = false;
    setSettings((prev) => {
      const next = edit(prev);
      changed = next !== prev;
      return next;
    });
    if (changed) track(ids);
  }

  function addPresets() {
    let outcome = { kind: "none" } as ReturnType<typeof addPresetRolesEdit>;
    setSettings((prev) => {
      outcome = addPresetRolesEdit(prev, presetRoles(locale));
      return outcome.kind === "added" ? outcome.settings : prev;
    });
    if (outcome.kind === "added") {
      track(outcome.ids, outcome.ids);
    } else if (outcome.kind === "none") {
      setNotice({ tone: "info", text: t("rolesPage.presetsNone") });
    } else {
      setNotice({
        tone: "error",
        text: t("rolesPage.presetsOverLimit")
          .replace("{count}", String(outcome.count))
          .replace("{limit}", String(ROLE_LIMITS.roles)),
      });
    }
  }

  async function remove(role: Role) {
    const name = roleDisplayText(role.name) || role.id;
    const confirmed = await confirm({
      title: t("roles.delete.title").replace("{name}", name),
      description: t("roles.delete.body"),
      confirmLabel: t("roles.delete.confirm"),
      cancelLabel: t("roles.form.cancel"),
      tone: "destructive",
    });
    if (confirmed) apply([role.id], (prev) => removeRoleEdit(prev, role.id));
  }

  function save(data: RoleFormData) {
    const target = editing;
    if (!target) return;
    apply(target === "new" ? [] : [target.id], (prev) => saveRoleEdit(prev, target, data));
  }

  const savingNow = pending?.seenSaving === true && saveState.status === "saving";
  const newRoleButton = (
    <Button
      size="sm"
      className="h-8 gap-1.5 px-3"
      disabled={atLimit}
      title={
        atLimit ? t("roles.section.limit").replace("{count}", String(ROLE_LIMITS.roles)) : undefined
      }
      onClick={() => setEditing("new")}
    >
      <Plus className="size-3.5" />
      {t("roles.section.add")}
    </Button>
  );

  return (
    <div className="hub-page relative flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-background">
      <div className="relative z-10 flex h-full min-h-0 flex-col overflow-hidden">
        <HubHeader
          icon={<IdCard className="size-5" />}
          title={t("settings.navRoles")}
          subtitle={supported ? t("rolesPage.subtitle") : undefined}
          wrapSubtitle
          actions={
            supported ? (
              <>
                <Badge variant="muted" className="h-7 tabular-nums" data-roles-count="">
                  {t("roles.section.count").replace("{count}", String(roles.length))}
                </Badge>
                {newRoleButton}
                <DropdownMenu>
                  <DropdownMenuTrigger
                    render={<Button variant="outline" size="icon-sm" className="rounded-full" />}
                    aria-label={t("rolesPage.more")}
                    data-roles-page-menu=""
                  >
                    <MoreHorizontal className="size-4" />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end">
                    <DropdownMenuItem data-roles-page-action="presets" onSelect={addPresets}>
                      {t("rolesPage.addPresets")}
                    </DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>
              </>
            ) : null
          }
        />
        <div className="hub-scroll min-h-0 flex-1 overflow-y-auto px-4 pb-6 sm:px-6 lg:px-8 xl:px-10">
          <div className="hub-content-stage mx-auto flex w-full max-w-1320px flex-col gap-4">
            {notice ? (
              <div
                role={notice.tone === "error" ? "alert" : "status"}
                data-roles-notice={notice.tone}
                className={cn(
                  "flex items-start gap-2 rounded-xl border px-3 py-2 text-sm",
                  notice.tone === "error"
                    ? "border-destructive/30 bg-destructive/5 text-destructive"
                    : notice.tone === "warning"
                      ? "border-warning/30 bg-warning/5 text-warning"
                      : "border-border bg-muted/40 text-foreground",
                )}
              >
                <p className="min-w-0 flex-1 break-words">{notice.text}</p>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  className="shrink-0 rounded-full"
                  aria-label={t("rolesPage.dismiss")}
                  onClick={() => setNotice(null)}
                >
                  <X className="size-3.5" />
                </Button>
              </div>
            ) : null}
            {!supported ? (
              <p
                role="status"
                data-roles-unsupported=""
                className="rounded-xl border border-border bg-muted/40 px-4 py-3 text-sm text-muted-foreground"
              >
                {t("rolesPage.unsupported")}
              </p>
            ) : roles.length === 0 ? (
              <section
                data-roles-empty=""
                className="mx-auto flex max-w-lg flex-col items-center gap-3 py-12 text-center"
              >
                <div className="flex size-12 items-center justify-center rounded-2xl border border-border bg-card text-muted-foreground">
                  <IdCard className="size-6" />
                </div>
                <h2 className="text-base font-semibold">{t("roles.section.empty")}</h2>
                <p className="text-sm leading-relaxed text-muted-foreground">
                  {t("rolesPage.emptyBody")}
                </p>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                  {newRoleButton}
                  <Button
                    size="sm"
                    variant="outline"
                    className="h-8 px-3"
                    data-roles-empty-presets=""
                    onClick={addPresets}
                  >
                    {t("rolesPage.addPresets")}
                  </Button>
                </div>
              </section>
            ) : (
              <div
                data-roles-grid=""
                className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,13rem),1fr))] gap-4"
              >
                {roles.map((role) => {
                  const saving = savingNow && pending?.ids.includes(role.id) === true;
                  return (
                    <RoleCard
                      key={role.id}
                      role={role}
                      modelLabel={modelLabel(role) ?? t("rolesPage.followSession")}
                      saving={saving}
                      startBlocked={
                        !role.enabled
                          ? t("rolesPage.startDisabled")
                          : saving
                            ? t("rolesPage.startSaving")
                            : undefined
                      }
                      onEdit={() => setEditing(role)}
                      onSetEnabled={(enabled) =>
                        apply([role.id], (prev) => setRoleEnabledEdit(prev, role.id, enabled))
                      }
                      onStart={
                        onStartConversationWithRole
                          ? () => onStartConversationWithRole(role.id)
                          : undefined
                      }
                      onDelete={() => void remove(role)}
                    />
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
      {editing ? (
        <RoleModal
          initialData={editing === "new" ? undefined : editing}
          modelOptions={modelOptions}
          avatarIcons={settings.roleAvatarIcons === true}
          onSave={save}
          onClose={() => setEditing(null)}
        />
      ) : null}
      {dialog}
    </div>
  );
}
