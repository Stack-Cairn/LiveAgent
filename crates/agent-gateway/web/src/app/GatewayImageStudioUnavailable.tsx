import { Button } from "@liveagent/ui/components/ui/button";
import { t as translate } from "@liveagent/ui/i18n/index";
import type { ReactNode } from "react";
import type { AppSettings } from "@/lib/settings";

/** The image studio hub when the WebUI cannot reach the image service, with a retry. */
export function GatewayImageStudioUnavailable(props: {
  locale: AppSettings["locale"];
  message: ReactNode;
  /** Omitted when there is no identity to connect with. */
  onRetry?: () => void;
}) {
  const { locale, message, onRetry } = props;
  return (
    <section className="relative flex min-h-0 flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
      <h1 className="text-lg font-semibold">{translate("imageStudio.name", locale)}</h1>
      <p role="status" className="max-w-lg text-sm text-muted-foreground">
        {message}
      </p>
      {onRetry && (
        <Button variant="outline" onClick={onRetry}>
          {translate("imageStudio.retryConnect", locale)}
        </Button>
      )}
    </section>
  );
}
