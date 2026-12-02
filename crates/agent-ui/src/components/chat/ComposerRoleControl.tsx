// The composer's role picker (K-brain session_roles). Before a conversation's first message the
// user can pick one of the enabled roles; the first message creates the session with it. After
// that the session's own role (its summary's snapshot) is shown read-only, and conversations
// without one show nothing. Picking a role with a model switches this composer to that model
// and reasoning level; a later manual model change wins, and the model control then drops the
// "set by role" note. Every pane renders its own control for its own conversation.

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
import { Check, ChevronDown, User } from "../IconSet";
import { RoleAvatar } from "../roles/RoleAvatar";
import { Button } from "../ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "../ui/dropdown-menu";

type ComposerRoleControlProps = {
  conversationId: string;
  isSending: boolean;
  disabled?: boolean;
  modelOptions: readonly SharedModelOption<string>[];
  selectedValue?: string;
  onSelectModel: (selection: SelectedModel) => void;
  onChatRuntimeControlsChange: (patch: Partial<ChatRuntimeControls>) => void;
};

function roleModelValue(role: Role | undefined): string | undefined {
  return role?.model ? toModelValue(role.model.customProviderId, role.model.model) : undefined;
}

/** The pending role while the conversation can still take one; undefined otherwise. */
function useChosenRole(conversationId: string): Role | undefined {
  const host = useComposerRoles();
  const pendingId = usePendingRoleId(conversationId);
  if (!host.supported || !pendingId) return undefined;
  return host.roles.find((role) => role.id === pendingId && role.enabled);
}

/**
 * The model control's label: notes "set by role" while the picked role's model is the one the
 * composer will send.
 */
export function useRoleModelLabel(
  conversationId: string,
  selectedValue: string | undefined,
  label: string,
): string {
  const { t } = useLocale();
  const chosen = useChosenRole(conversationId);
  const value = roleModelValue(chosen);
  return value && value === selectedValue
    ? `${label} · ${t("roles.composer.modelFromRole")}`
    : label;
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
  const host = useComposerRoles();
  const pendingId = usePendingRoleId(conversationId);
  const sessionRole = useConversationRole(conversationId);
  const canChoose = host.supported && !isSending && host.canChoose(conversationId);
  const enabledRoles = host.roles.filter((role) => role.enabled);
  const chosen = pendingId ? enabledRoles.find((role) => role.id === pendingId) : undefined;
  const reasoningRef = useRef<{
    value: string;
    reasoning: NonNullable<SelectedModel["reasoning"]>;
  }>(null);

  // A pick whose role was deleted or disabled, or whose backend lost roles, is dropped while
  // the conversation can still choose; once the session carries its role the pick is done.
  useEffect(() => {
    if (!pendingId) return;
    if (sessionRole || (canChoose && !chosen) || !host.supported) {
      setPendingRole(conversationId, null);
    }
  }, [canChoose, chosen, conversationId, host.supported, pendingId, sessionRole]);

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

  if (sessionRole) return <LockedRole role={sessionRole} />;
  // Sending the first message, or sent and the summary with the role has not arrived yet.
  if (!canChoose) return chosen ? <LockedRole role={chosen} /> : null;
  if (enabledRoles.length === 0) return null;

  const choose = (role: Role | null) => {
    setPendingRole(conversationId, role?.id ?? null);
    const value = roleModelValue(role ?? undefined);
    if (!role?.model || !value || !modelOptions.some((option) => option.value === value)) return;
    const { customProviderId, model, reasoning } = role.model;
    reasoningRef.current = reasoning ? { value, reasoning } : null;
    if (value !== selectedValue) onSelectModel({ customProviderId, model });
    else if (reasoning) {
      reasoningRef.current = null;
      onChatRuntimeControlsChange(
        reasoning === "off" ? { thinkingEnabled: false } : { thinkingEnabled: true, reasoning },
      );
    }
  };
  const modelLabel = (role: Role) => {
    const value = roleModelValue(role);
    if (!value) return null;
    return modelOptions.find((option) => option.value === value)?.label ?? role.model?.model;
  };
  const chosenName = chosen ? roleDisplayText(chosen.name) : "";
  const triggerTitle = chosen
    ? [chosenName, t("roles.composer.chosenHint")].join("\n")
    : t("roles.composer.choose");

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            disabled={disabled}
            data-composer-role={chosen ? "chosen" : "choose"}
            title={triggerTitle}
            aria-label={chosen ? `${t("roles.composer.button")}: ${chosenName}` : triggerTitle}
            className={cn(COMPOSER_CONTROL_TRIGGER_CLASS, "data-popup-open:bg-muted/60")}
          />
        }
      >
        {chosen ? (
          <RoleAvatar name={chosenName} avatar={chosen.avatar} size="sm" title="" />
        ) : (
          <User className="size-4 shrink-0" />
        )}
        <span className="min-w-0 truncate @max-[480px]:hidden">
          {chosen ? chosenName : t("roles.composer.button")}
        </span>
        <ChevronDown className="size-3 shrink-0 text-muted-foreground @max-[480px]:hidden" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        side="top"
        align="start"
        variant="soft"
        className="w-80 max-w-[calc(100vw-16px)]"
      >
        {enabledRoles.map((role) => {
          const name = roleDisplayText(role.name);
          const model = modelLabel(role);
          return (
            <DropdownMenuItem
              key={role.id}
              data-composer-role-option={role.id}
              onSelect={() => choose(role)}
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
                  <span className="block break-all text-xs text-muted-foreground">{model}</span>
                ) : null}
              </span>
              {role.id === chosen?.id ? <Check className="mt-1 size-3.5 shrink-0" /> : null}
            </DropdownMenuItem>
          );
        })}
        <DropdownMenuSeparator />
        <DropdownMenuItem data-composer-role-option="" onSelect={() => choose(null)}>
          <span className="flex-1 text-sm">{t("roles.composer.none")}</span>
          {chosen ? null : <Check className="size-3.5 shrink-0" />}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
