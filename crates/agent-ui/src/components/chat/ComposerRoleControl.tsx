// The composer's role picker (K-brain session_roles). Before a conversation's first message the
// user can pick one of the enabled roles; the first message creates the session with it. After
// that only the session's own role (its summary's snapshot) is shown, read-only, and
// conversations without one show nothing. A picked role that can no longer be used (deleted,
// disabled, or the backend lost roles) stays picked and blocks sending until the user removes
// or changes it: a session is never created without the role the user chose. Picking a role
// with a model switches this composer to that model and reasoning level for this conversation
// only; when that model is not available, or another model is selected later, the control says
// which model the session will use. Every pane renders its own control for its own conversation.

import "@liveagent/ui/i18n/namespaces/roles";
import { useEffect, useRef } from "react";
import { useLocale } from "../../i18n/index";
import { useConversationRole } from "../../lib/chat/childSessionActivity";
import { COMPOSER_CONTROL_TRIGGER_CLASS } from "../../lib/chat/composerControlStyles";
import { setPendingRole, useComposerRoles, usePendingRoleId } from "../../lib/chat/composerRoles";
import type { SharedModelOption } from "../../lib/models/modelOptions";
import { toModelValue } from "../../lib/models/modelValue";
import { roleDisplayText, type SessionRole } from "../../lib/settings/roles";
import type { ChatRuntimeControls, Role, SelectedModel } from "../../lib/settings/types";
import { cn } from "../../lib/shared/utils";
import { AlertTriangle, Check, ChevronDown, User } from "../IconSet";
import { RoleAvatar } from "../roles/RoleAvatar";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

/** A model switch made because a role was picked: it applies to this conversation only. */
type RoleModelSelectOptions = { fromRole: true };

type ComposerRoleControlProps = {
  conversationId: string;
  isSending: boolean;
  disabled?: boolean;
  modelOptions: readonly SharedModelOption<string>[];
  selectedValue?: string;
  onSelectModel: (selection: SelectedModel, options?: RoleModelSelectOptions) => void;
  onChatRuntimeControlsChange: (patch: Partial<ChatRuntimeControls>) => void;
};

type Translate = (key: string) => string;

function roleModelValue(role: Role | undefined): string | undefined {
  return role?.model ? toModelValue(role.model.customProviderId, role.model.model) : undefined;
}

function modelLabelOf(
  options: readonly SharedModelOption<string>[],
  value: string | undefined,
): string | undefined {
  return value ? options.find((option) => option.value === value)?.label : undefined;
}

/** The pending pick of a conversation that can still take a role, usable or not. */
function usePendingPick(conversationId: string) {
  const host = useComposerRoles();
  const pendingId = usePendingRoleId(conversationId);
  const draft = host.canChoose(conversationId);
  const role = pendingId ? host.roles.find((item) => item.id === pendingId) : undefined;
  const usable = host.supported && role?.enabled ? role : undefined;
  return { host, pendingId, draft, role, usable };
}

/** Why a picked role cannot be used, or null. */
function unavailableText(t: Translate, pendingId: string, role: Role | undefined): string {
  return t("roles.composer.unavailable").replace(
    "{name}",
    role ? roleDisplayText(role.name) || pendingId : pendingId,
  );
}

/**
 * The composer's model label and send block: the label notes "set by role" while the picked
 * role's model is the one the composer will send; sending is blocked while the picked role
 * cannot be used (the host's own `sendBlockedReason` comes first).
 */
export function useComposerRole(props: {
  conversationId: string;
  selectedValue?: string;
  currentModelLabel: string;
  sendBlockedReason?: string | null;
}): { label: string; sendBlockedReason: string | null } {
  const { conversationId, selectedValue, currentModelLabel: label } = props;
  const { t } = useLocale();
  const { pendingId, draft, role, usable } = usePendingPick(conversationId);
  const value = draft ? roleModelValue(usable) : undefined;
  return {
    label:
      value && value === selectedValue ? `${label} · ${t("roles.composer.modelFromRole")}` : label,
    sendBlockedReason:
      props.sendBlockedReason ||
      (draft && pendingId && !usable ? unavailableText(t, pendingId, role) : null),
  };
}

/** Which model the session uses when it is not the role's own; null when it is. */
function roleModelNote(
  t: Translate,
  role: Role,
  options: readonly SharedModelOption<string>[],
  selectedValue: string | undefined,
): string | null {
  const value = roleModelValue(role);
  if (!value || value === selectedValue) return null;
  const current = modelLabelOf(options, selectedValue) ?? t("roles.composer.currentModel");
  const own = modelLabelOf(options, value);
  return (own ? t("roles.composer.modelNotUsed") : t("roles.composer.modelUnavailable"))
    .replace("{model}", own ?? role.model?.model ?? "")
    .replaceAll("{current}", current);
}

function LockedRole(props: { role: Pick<SessionRole, "name" | "avatar"> & { access?: string } }) {
  const { t } = useLocale();
  const { role } = props;
  const name = roleDisplayText(role.name);
  const readonly = role.access === "readonly";
  const lines = [
    readonly ? `${name} · ${t("roles.composer.readonly")}` : name,
    t("roles.composer.lockedHint"),
  ];
  return (
    <span
      data-composer-role="locked"
      title={lines.join("\n")}
      className={cn(COMPOSER_CONTROL_TRIGGER_CLASS, "cursor-default hover:bg-transparent")}
    >
      <RoleAvatar name={name} avatar={role.avatar} size="sm" title="" />
      <span className="min-w-0 truncate @max-[480px]:hidden">{name}</span>
      {readonly ? (
        <span className="shrink-0 text-muted-foreground @max-[480px]:hidden">
          {t("roles.composer.readonly")}
        </span>
      ) : null}
    </span>
  );
}

export function ComposerRoleControl(props: ComposerRoleControlProps) {
  const {
    conversationId,
    isSending,
    disabled,
    modelOptions,
    selectedValue,
    onSelectModel,
    onChatRuntimeControlsChange,
  } = props;
  const { t } = useLocale();
  const { host, pendingId, draft, role: pendingRole, usable } = usePendingPick(conversationId);
  const sessionRole = useConversationRole(conversationId);
  const enabledRoles = host.supported ? host.roles.filter((role) => role.enabled) : [];
  const chosen = usable;
  const reasoningRef = useRef<{
    value: string;
    reasoning: NonNullable<SelectedModel["reasoning"]>;
  }>(null);
  // A role's model switch asked of a pane that only took focus (an unfocused pane's model
  // control focuses it instead of switching): asked again, a few times, until it lands.
  const switchRef = useRef<{ value: string; selection: SelectedModel; tries: number } | null>(null);

  // Once the conversation has a session, only its summary's role is shown; a pick left over
  // (the session was created without it) is dropped. A draft keeps its pick, usable or not.
  useEffect(() => {
    if (pendingId && (sessionRole || (!draft && !isSending))) setPendingRole(conversationId, null);
  }, [conversationId, draft, isSending, pendingId, sessionRole]);

  // The backend does not apply a role's reasoning level; the composer sets it once the role's
  // model is selected.
  useEffect(() => {
    const pending = reasoningRef.current;
    if (!pending || pending.value !== selectedValue) return;
    reasoningRef.current = null;
    onChatRuntimeControlsChange(
      pending.reasoning === "off"
        ? { thinkingEnabled: false }
        : { thinkingEnabled: true, reasoning: pending.reasoning },
    );
  }, [onChatRuntimeControlsChange, selectedValue]);

  useEffect(() => {
    const pending = switchRef.current;
    if (!pending) return;
    if (pending.value === selectedValue || pending.tries >= 3) {
      switchRef.current = null;
      return;
    }
    pending.tries += 1;
    onSelectModel(pending.selection, { fromRole: true });
  }, [onSelectModel, selectedValue]);

  if (sessionRole) return <LockedRole role={sessionRole} />;
  // Sending the first message, or a session without a role: no picker.
  if (!draft || isSending) return isSending && chosen ? <LockedRole role={chosen} /> : null;
  if (!pendingId && enabledRoles.length === 0) return null;

  const choose = (role: Role | null) => {
    reasoningRef.current = null;
    switchRef.current = null;
    setPendingRole(conversationId, role?.id ?? null);
    const value = roleModelValue(role ?? undefined);
    if (!role?.model || !value || !modelOptions.some((option) => option.value === value)) return;
    const { customProviderId, model, reasoning } = role.model;
    reasoningRef.current = reasoning ? { value, reasoning } : null;
    if (value !== selectedValue) {
      switchRef.current = { value, selection: { customProviderId, model }, tries: 0 };
      onSelectModel({ customProviderId, model }, { fromRole: true });
    } else if (reasoning) {
      reasoningRef.current = null;
      onChatRuntimeControlsChange(
        reasoning === "off" ? { thinkingEnabled: false } : { thinkingEnabled: true, reasoning },
      );
    }
  };
  const modelLine = (role: Role) => {
    const value = roleModelValue(role);
    if (!value) return null;
    return modelLabelOf(modelOptions, value) ?? role.model?.model ?? null;
  };
  const unavailable = pendingId && !chosen ? unavailableText(t, pendingId, pendingRole) : null;
  const note = chosen ? roleModelNote(t, chosen, modelOptions, selectedValue) : null;
  const chosenName = chosen ? roleDisplayText(chosen.name) : "";
  const chosenModel = chosen ? modelLine(chosen) : null;
  const triggerTitle = unavailable
    ? unavailable
    : chosen
      ? [
          chosenName,
          chosenModel ? t("roles.composer.model").replace("{model}", chosenModel) : null,
          note,
          t("roles.composer.chosenHint"),
        ]
          .filter(Boolean)
          .join("\n")
      : t("roles.composer.choose");
  const state = unavailable ? "unavailable" : chosen ? "chosen" : "choose";

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            disabled={disabled}
            data-composer-role={state}
            title={triggerTitle}
            aria-label={chosen ? `${t("roles.composer.button")}: ${chosenName}` : triggerTitle}
            className={cn(
              COMPOSER_CONTROL_TRIGGER_CLASS,
              "data-popup-open:bg-muted/60",
              unavailable ? "text-destructive" : null,
            )}
          />
        }
      >
        {chosen ? (
          <RoleAvatar name={chosenName} avatar={chosen.avatar} size="sm" title="" />
        ) : unavailable ? (
          <AlertTriangle className="size-4 shrink-0" />
        ) : (
          <User className="size-4 shrink-0" />
        )}
        <span className="min-w-0 truncate @max-[480px]:hidden">
          {chosen
            ? chosenName
            : unavailable
              ? t("roles.composer.unavailableShort")
              : t("roles.composer.button")}
        </span>
        {note ? (
          <span data-composer-role-model-note={note} className="shrink-0 text-amber-600">
            <AlertTriangle className="size-3.5" />
          </span>
        ) : null}
        <ChevronDown className="size-3 shrink-0 text-muted-foreground @max-[480px]:hidden" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        variant="soft"
        className="w-80 max-w-[calc(100vw-16px)]"
      >
        {unavailable ? (
          <p data-composer-role-unavailable="" className="px-2 py-1.5 text-xs text-destructive">
            {unavailable}
          </p>
        ) : null}
        {enabledRoles.map((role) => {
          const name = roleDisplayText(role.name);
          const model = modelLine(role);
          const missing = Boolean(model && !modelLabelOf(modelOptions, roleModelValue(role)));
          return (
            <DropdownMenuItem
              key={role.id}
              data-composer-role-option={role.id}
              onSelect={() => choose(role)}
              title={model ? t("roles.composer.model").replace("{model}", model) : undefined}
              className="items-start gap-2 py-2"
            >
              <RoleAvatar name={name} avatar={role.avatar} size="md" title="" />
              <span className="min-w-0 flex-1">
                <span className="flex items-center gap-1.5">
                  <span className="break-words text-sm font-medium">{name}</span>
                  {role.access === "readonly" ? (
                    <span className="shrink-0 text-xs text-muted-foreground">
                      {t("roles.composer.readonly")}
                    </span>
                  ) : null}
                </span>
                {role.description ? (
                  <span
                    className="line-clamp-2 break-words text-xs text-muted-foreground"
                    title={role.description}
                  >
                    {role.description}
                  </span>
                ) : null}
                {model ? (
                  <span
                    className={cn(
                      "block break-all text-xs",
                      missing ? "text-amber-600" : "text-muted-foreground",
                    )}
                  >
                    {missing ? t("roles.composer.modelMissing").replace("{model}", model) : model}
                  </span>
                ) : null}
              </span>
              {role.id === chosen?.id ? <Check className="mt-1 size-3.5 shrink-0" /> : null}
            </DropdownMenuItem>
          );
        })}
        {enabledRoles.length > 0 ? <DropdownMenuSeparator /> : null}
        <DropdownMenuItem data-composer-role-option="" onSelect={() => choose(null)}>
          <span className="flex-1 text-sm">{t("roles.composer.none")}</span>
          {pendingId ? null : <Check className="size-3.5 shrink-0" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
