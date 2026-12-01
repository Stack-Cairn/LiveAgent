// Text shown for a failed chat command or run, resolved when the failure arrives in the
// current locale. Moved out of GatewayApp.tsx; it also sees every failure code first, so a
// refused child session is recorded here and hides the WebUI entry for the connection.
import "@liveagent/ui/i18n/namespaces/childSessions";
import { type Locale, t as translate } from "@liveagent/ui/i18n/index";
import { describeChatRunFailure } from "@liveagent/ui/lib/chat/modelConfigRejection";
import { useCallback } from "react";
import {
  isChildSessionsUnsupportedFailure,
  noteGatewayChildSessionsFailure,
} from "./gatewayChildSessionSupport";

export function useGatewayChatFailureDescriber(localeRef: { readonly current: Locale }) {
  return useCallback(
    (errorCode: string | null | undefined, message: string) => {
      const text = (key: string) => translate(key, localeRef.current);
      if (isChildSessionsUnsupportedFailure(errorCode, message)) {
        noteGatewayChildSessionsFailure(errorCode, message);
        return text("chat.childSessions.unavailable.unsupported");
      }
      return describeChatRunFailure(errorCode, message, text);
    },
    [localeRef],
  );
}
