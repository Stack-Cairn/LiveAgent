import { isStandaloneApp } from "@/lib/mobileShell";

/** Inside the Android app: shared UI uses its phone layout. */
export function isPhoneApp(): boolean {
  return isStandaloneApp();
}
