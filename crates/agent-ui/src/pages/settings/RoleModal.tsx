// The form of one role: name, duties, prompt, avatar, model (with its reasoning level) and the
// read-only switch. It checks the fields as K-brain's validateRole does, so a save is not
// refused for a reason the form could have shown.

import "@liveagent/ui/i18n/namespaces/roles";
import "@liveagent/ui/i18n/namespaces/settings";
import { useState } from "react";
import { RoleAvatarPicker } from "../../components/roles/RoleAvatarPicker";
import { FormField } from "../../components/settings/FormField";
import { Button } from "../../components/ui/button";
import {
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../../components/ui/dialog";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import { Switch } from "../../components/ui/switch";
import { Textarea } from "../../components/ui/textarea";
import { useLocale } from "../../i18n/index";
import { parseModelValue, toModelValue } from "../../lib/models/modelValue";
import { ROLE_LIMITS, roleFieldProblem, roleIconGlyph } from "../../lib/settings/roles";
import type { ReasoningLevel, Role } from "../../lib/settings/types";
import { ModelPicker, type ModelPickerOption } from "./modelPicker";

export type RoleFormData = Omit<Role, "id" | "enabled">;

const REASONING_LEVELS: readonly ReasoningLevel[] = [
  "off",
  "minimal",
  "low",
  "medium",
  "high",
  "xhigh",
  "max",
];
// Radix SelectItem rejects an empty value; "follow" stores no reasoning level.
const FOLLOW_REASONING = "__follow__";

function Counter(props: { count: number; max: number }) {
  const { t } = useLocale();
  return (
    <span className="text-xs tabular-nums text-muted-foreground">
      {t("roles.form.characters")
        .replace("{count}", props.count.toLocaleString())
        .replace("{max}", props.max.toLocaleString())}
    </span>
  );
}

export function RoleModal(props: {
  initialData?: Role;
  modelOptions: ModelPickerOption[];
  /** The backend stores avatar icons (role_avatar_icons): the avatar picker offers icons. */
  avatarIcons?: boolean;
  onSave: (data: RoleFormData) => void;
  onClose: () => void;
}) {
  const { initialData, modelOptions, avatarIcons = false, onSave, onClose } = props;
  const { t } = useLocale();
  const [name, setName] = useState(initialData?.name ?? "");
  const [description, setDescription] = useState(initialData?.description ?? "");
  const [prompt, setPrompt] = useState(initialData?.prompt ?? "");
  const [avatar, setAvatar] = useState(initialData?.avatar);
  const [model, setModel] = useState(initialData?.model);
  const [readonly, setReadonly] = useState(initialData?.access === "readonly");
  const [showProblem, setShowProblem] = useState(false);
  const modelValue = model ? toModelValue(model.customProviderId, model.model) : "";
  // A role's model may be one this device does not list; keep it selectable.
  const options =
    model && !modelOptions.some((option) => option.value === modelValue)
      ? [
          ...modelOptions,
          { value: modelValue, label: model.model, providerName: model.customProviderId },
        ]
      : modelOptions;
  const data: RoleFormData = {
    name: name.trim(),
    description,
    prompt,
    // An icon avatar's glyph follows the name, so clients without icons show its initial.
    ...(avatar
      ? {
          avatar: avatar.icon
            ? { glyph: roleIconGlyph(name), color: avatar.color, icon: avatar.icon }
            : { glyph: avatar.glyph.trim(), color: avatar.color },
        }
      : {}),
    ...(model ? { model } : {}),
    ...(readonly ? { access: "readonly" as const } : {}),
  };
  const problem = roleFieldProblem(data);

  function handleSave() {
    if (problem) {
      setShowProblem(true);
      return;
    }
    onSave(data);
    onClose();
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="flex h-[min(48rem,calc(100dvh-2rem))] max-w-xl flex-col"
        closeLabel={t("roles.form.cancel")}
        showCloseButton
      >
        <DialogHeader>
          <DialogTitle>
            {initialData ? t("roles.form.editTitle") : t("roles.form.addTitle")}
          </DialogTitle>
        </DialogHeader>
        <DialogBody className="space-y-5">
          <FormField>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="role-name">{t("roles.form.name")}</Label>
              <Counter count={[...name.trim()].length} max={ROLE_LIMITS.name} />
            </div>
            <Input
              variant="plain"
              id="role-name"
              value={name}
              placeholder={t("roles.form.namePlaceholder")}
              onChange={(event) => setName(event.currentTarget.value)}
            />
          </FormField>
          <FormField>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="role-description">{t("roles.form.description")}</Label>
              <Counter count={[...description].length} max={ROLE_LIMITS.description} />
            </div>
            <Textarea
              variant="plain"
              id="role-description"
              value={description}
              placeholder={t("roles.form.descriptionPlaceholder")}
              onChange={(event) => setDescription(event.currentTarget.value)}
              className="min-h-16 resize-y"
            />
          </FormField>
          <FormField>
            <div className="flex items-center justify-between gap-3">
              <Label htmlFor="role-prompt">{t("roles.form.prompt")}</Label>
              <Counter count={[...prompt].length} max={ROLE_LIMITS.prompt} />
            </div>
            <Textarea
              variant="plain"
              id="role-prompt"
              value={prompt}
              placeholder={t("roles.form.promptPlaceholder")}
              onChange={(event) => setPrompt(event.currentTarget.value)}
              className="min-h-48 resize-y font-mono text-sm leading-6"
            />
            <p className="text-xs leading-relaxed text-muted-foreground">
              {t("roles.form.promptHint")}
            </p>
          </FormField>
          <FormField>
            <Label>{t("roles.form.avatar")}</Label>
            <RoleAvatarPicker
              name={name}
              value={avatar}
              onChange={setAvatar}
              icons={avatarIcons}
            />
          </FormField>
          <FormField>
            <Label>{t("roles.form.model")}</Label>
            <ModelPicker
              options={options}
              value={modelValue}
              placeholder={t("roles.form.modelPlaceholder")}
              noneLabel={t("roles.form.modelNone")}
              ariaLabel={t("roles.form.model")}
              onChange={(value) => {
                const parsed = parseModelValue(value);
                setModel(
                  parsed
                    ? { ...parsed, ...(model?.reasoning ? { reasoning: model.reasoning } : {}) }
                    : undefined,
                );
              }}
            />
            {model ? (
              <div className="flex items-center gap-3">
                <span className="text-xs text-muted-foreground">{t("roles.form.reasoning")}</span>
                <Select
                  value={model.reasoning ?? FOLLOW_REASONING}
                  onValueChange={(value) => {
                    const { reasoning: _reasoning, ...rest } = model;
                    setModel(
                      value === FOLLOW_REASONING
                        ? rest
                        : { ...rest, reasoning: value as ReasoningLevel },
                    );
                  }}
                >
                  <SelectTrigger className="h-8 w-48" aria-label={t("roles.form.reasoning")}>
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={FOLLOW_REASONING}>
                      {t("roles.form.reasoningFollow")}
                    </SelectItem>
                    {REASONING_LEVELS.map((level) => (
                      <SelectItem key={level} value={level}>
                        {t(`settings.reasoning.${level}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>
            ) : null}
          </FormField>
          <FormField>
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <Label htmlFor="role-readonly">{t("roles.form.readonly")}</Label>
                <p className="text-xs leading-relaxed text-muted-foreground">
                  {t("roles.form.readonlyHint")}
                </p>
              </div>
              <Switch
                id="role-readonly"
                checked={readonly}
                onCheckedChange={(checked) => setReadonly(checked === true)}
              />
            </div>
          </FormField>
        </DialogBody>
        <DialogFooter>
          {showProblem && problem ? (
            <p role="alert" className="mr-auto text-xs text-destructive">
              {t(`roles.form.invalid.${problem}`)}
            </p>
          ) : null}
          <DialogActions>
            <Button size="sm" variant="outline" onClick={onClose}>
              {t("roles.form.cancel")}
            </Button>
            <Button size="sm" onClick={handleSave} disabled={!name.trim()}>
              {t("roles.form.save")}
            </Button>
          </DialogActions>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
