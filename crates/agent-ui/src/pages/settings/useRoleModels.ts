// The models a role can be bound to (the role form's picker) and the name a role's model shows,
// shared by the settings' roles section and the roles page.
import { useMemo } from "react";
import { buildModelOptions } from "../../lib/models/modelOptions";
import { toModelValue } from "../../lib/models/modelValue";
import type { AppSettings, Role } from "../../lib/settings/types";
import type { ModelPickerOption } from "./modelPicker";

export function useRoleModels(settings: AppSettings): {
  modelOptions: ModelPickerOption[];
  /** The model's label; its raw name when this device does not list it; undefined without one. */
  modelLabel: (role: Role) => string | undefined;
} {
  return useMemo(() => {
    const modelOptions = buildModelOptions(settings).map((option) => ({
      value: option.value,
      label: option.label,
      providerName: option.providerName,
      providerId: option.providerId,
      providerType: option.providerType,
    }));
    const modelLabel = (role: Role) => {
      if (!role.model) return undefined;
      const value = toModelValue(role.model.customProviderId, role.model.model);
      return modelOptions.find((option) => option.value === value)?.label ?? role.model.model;
    };
    return { modelOptions, modelLabel };
  }, [settings]);
}
