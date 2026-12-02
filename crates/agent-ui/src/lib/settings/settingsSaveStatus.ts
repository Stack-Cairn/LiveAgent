// The host's settings save state outside the settings overlay. Pages that edit settings in the
// workbench (the roles page) show whether their change was saved, and why not when the backend
// refused it. Each host publishes the state its save queue reports.
import { useSyncExternalStore } from "react";
import type { SettingsSaveState } from "../../contracts/registry";

let current: SettingsSaveState = { status: "idle" };
const listeners = new Set<() => void>();

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function publishSettingsSaveState(next: SettingsSaveState): void {
  if (next === current) return;
  current = next;
  for (const listener of listeners) listener();
}

export function useSettingsSaveState(): SettingsSaveState {
  return useSyncExternalStore(
    subscribe,
    () => current,
    () => current,
  );
}
