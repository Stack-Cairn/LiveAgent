import {
  ArrowRight,
  Eye,
  EyeOff,
  History,
  Key,
  Lock,
  MessageSquareText,
  Shield,
  Timer,
} from "@liveagent/ui/components/IconSet";
import { Button } from "@liveagent/ui/components/ui/button";
import { useLocale } from "@liveagent/ui/i18n/index";
import { cn } from "@liveagent/ui/lib/shared/utils";
import { type FormEvent, useState } from "react";
import { isGatewayAuthErrorKey } from "@/lib/gatewayAuth";
import { isMobileShell, requestGatewayChange } from "@/lib/mobileShell";

type LoginPageProps = {
  token: string;
  error: string | null;
  isSubmitting: boolean;
  onTokenChange: (token: string) => void;
  onSubmit: () => void;
};

const features = [
  {
    icon: MessageSquareText,
    titleKey: "login.featureRemoteChatTitle",
    descKey: "login.featureRemoteChat",
    accent:
      "[&>div:first-child]:bg-hsl-215-80-52-0p1 [&>div:first-child]:text-hsl-215-80-52 dark:[&>div:first-child]:bg-hsl-215-80-60-0p14 dark:[&>div:first-child]:text-hsl-215-80-70",
  },
  {
    icon: History,
    titleKey: "login.featureHistoryResumeTitle",
    descKey: "login.featureHistoryResume",
    accent:
      "[&>div:first-child]:bg-hsl-255-60-56-0p1 [&>div:first-child]:text-hsl-255-60-56 dark:[&>div:first-child]:bg-hsl-255-60-60-0p14 dark:[&>div:first-child]:text-hsl-255-60-72",
  },
  {
    icon: Timer,
    titleKey: "login.featureCronControlTitle",
    descKey: "login.featureCronControl",
    accent:
      "[&>div:first-child]:bg-hsl-32-90-48-0p1 [&>div:first-child]:text-hsl-32-90-48 dark:[&>div:first-child]:bg-hsl-32-80-50-0p14 dark:[&>div:first-child]:text-hsl-32-80-64",
  },
];

export function LoginPage({ token, error, isSubmitting, onTokenChange, onSubmit }: LoginPageProps) {
  const { t } = useLocale();
  const [isFocused, setIsFocused] = useState(false);
  const [tokenVisible, setTokenVisible] = useState(false);
  const errorText = error && isGatewayAuthErrorKey(error) ? t(error) : error;
  const canSubmit = token.trim() !== "" && !isSubmitting;
  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (canSubmit) onSubmit();
  };

  return (
    <main
      className={cn(
        "relative grid min-h-100dvh place-items-center overflow-hidden bg-hsl-220-20-97 px-24px py-40px",
        "dark:bg-hsl-224-20-8 max-820:overflow-y-auto",
      )}
    >
      {/* Subtle mesh gradient backdrop */}
      <div
        className="pointer-events-none fixed inset-0 z-0 bg-[radial-gradient(ellipse_80%_60%_at_20%_10%,var(--ui-color-hsl-210-100-92-0p6),transparent_60%),radial-gradient(ellipse_60%_50%_at_80%_20%,var(--ui-color-hsl-250-80-92-0p4),transparent_50%),radial-gradient(ellipse_50%_60%_at_60%_90%,var(--ui-color-hsl-200-60-92-0p3),transparent_50%)] dark:bg-[radial-gradient(ellipse_80%_60%_at_20%_10%,var(--ui-color-hsl-210-80-20-0p3),transparent_60%),radial-gradient(ellipse_60%_50%_at_80%_20%,var(--ui-color-hsl-250-60-24-0p2),transparent_50%),radial-gradient(ellipse_50%_60%_at_60%_90%,var(--ui-color-hsl-200-50-18-0p2),transparent_50%)]"
        aria-hidden="true"
      />
      <div
        className={cn(
          "pointer-events-none fixed top-minus-120px left-minus-80px z-0 size-500px",
          "rounded-full bg-hsl-210-100-88-0p5 opacity-(--ui-opacity-0p5) blur-80px dark:bg-hsl-210-80-30-0p2 max-820:size-300px",
        )}
        aria-hidden="true"
      />
      <div
        className={cn(
          "pointer-events-none fixed right-minus-60px bottom-minus-100px z-0 size-400px",
          "rounded-full bg-hsl-250-70-88-0p4 opacity-(--ui-opacity-0p5) blur-80px dark:bg-hsl-250-60-30-0p15 max-820:size-250px",
        )}
        aria-hidden="true"
      />

      <div
        className={cn(
          "relative z-1 grid w-login-container-w grid-cols-login-container gap-0 overflow-hidden",
          "rounded-28px border border-solid border-glass-highlight bg-glass/70 shadow-login-container backdrop-blur-40px backdrop-saturate-160",
          "dark:border-glass-border/80 dark:bg-hsl-224-20-12-0p6 dark:shadow-login-container-2 max-1080:w-login-container-w-2 max-1080:grid-cols-login-container-2 max-820:rounded-3xl max-640:w-full max-640:rounded-20px",
          "max-380:rounded-2xl",
        )}
      >
        {/* Left: branding + features */}
        <div
          className={cn(
            "flex flex-col justify-center",
            "border-r border-solid border-r-glass-border/50 bg-glass/35 px-40px py-48px",
            "max-1080:border-r-0 max-1080:border-r-current max-1080:border-b max-1080:border-solid max-1080:border-b-glass-border/50 max-1080:px-32px",
            "max-1080:pt-36px max-1080:pb-28px max-820:px-24px max-820:pt-28px max-820:pb-20px max-640:px-20px max-640:pt-24px",
            "max-640:pb-18px max-380:px-16px max-380:pt-20px max-380:pb-14px",
          )}
        >
          <div className="flex items-center gap-12px max-380:gap-8px">
            <div
              className={cn(
                "flex size-40px shrink-0 items-center justify-center",
                "rounded-12px bg-primary text-primary-foreground shadow-[0_var(--spacing-2px)_var(--spacing-8px)_hsl(var(--primary)/0.2)]",
                "dark:shadow-[0_var(--spacing-2px)_var(--spacing-12px)_hsl(var(--primary)/0.3)] max-820:size-34px max-820:rounded-lg max-380:size-30px max-380:rounded-9px",
              )}
            >
              <Shield size={18} strokeWidth={2} className="max-380:size-14px" />
            </div>
            <h1
              className={cn(
                "m-0 text-3xl font-bold leading-1p15 tracking-minus-0p035em text-foreground",
                "max-820:text-2xl max-640:text-2xl max-380:text-2xl",
              )}
            >
              LiveAgent Gateway
            </h1>
          </div>
          <p
            className={cn(
              "mx-0 mt-14px mb-0",
              "text-sm leading-1p7 text-muted-foreground",
              "max-640:text-sm max-640:mt-10px max-380:text-xs max-380:leading-1p6",
            )}
          >
            {t("login.tagline")}
          </p>

          <div className="mt-32px flex flex-col gap-10px max-640:mt-20px max-640:gap-8px max-380:mt-16px max-380:gap-6px">
            {features.map((f) => (
              <div
                key={f.titleKey}
                className={cn(
                  "flex items-start gap-12px",
                  "rounded-xl border border-glass-border/55 bg-hsl-0-0-100-0p5 px-14px py-12px",
                  "transition-[background,border-color,transform] duration-200ms ease-default",
                  "hover:translate-x-2px hover:border-glass-border/75 hover:bg-hsl-0-0-100-0p75 motion-reduce:animate-none dark:bg-glass/65 dark:hover:border-hsl-0-0-100-0p1 dark:hover:bg-hsl-0-0-100-0p07",
                  "[&>div:first-child]:transition-transform [&>div:first-child]:duration-200ms [&>div:first-child]:ease-default hover:[&>div:first-child]:scale-[1.08] touch-primary:hover:translate-x-0 touch-primary:hover:border-glass-border/55 touch-primary:hover:bg-hsl-0-0-100-0p5 touch-primary:active:bg-hsl-0-0-100-0p75",
                  "touch-primary:dark:hover:bg-glass/65 touch-primary:dark:active:bg-hsl-0-0-100-0p07 touch-primary:hover:[&>div:first-child]:scale-100 max-820:rounded-12px max-820:px-12px max-820:py-10px max-640:items-center",
                  "max-640:py-9px max-380:gap-10px max-380:rounded-lg max-380:px-10px max-380:py-8px",
                  f.accent,
                )}
              >
                <div
                  className={cn(
                    "flex size-32px shrink-0 items-center justify-center rounded-9px",
                    "max-820:size-28px max-820:rounded-md max-380:size-26px max-380:rounded-7px",
                  )}
                >
                  <f.icon size={16} strokeWidth={2} />
                </div>
                <div className="min-w-0">
                  <strong className="block text-sm font-semibold mb-2px text-foreground max-640:text-xs max-640:mb-0">
                    {t(f.titleKey)}
                  </strong>
                  <span className="block text-xs leading-1p55 text-muted-foreground max-820:text-xs max-640:hidden">
                    {t(f.descKey)}
                  </span>
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: auth form */}
        <div
          className={cn(
            "flex items-center justify-center px-40px py-48px",
            "max-1080:px-32px max-1080:pt-28px max-1080:pb-36px max-820:px-24px max-820:pt-20px max-820:pb-28px max-640:px-20px max-640:pt-18px",
            "max-640:pb-24px max-380:px-16px max-380:pt-14px max-380:pb-20px",
          )}
        >
          <form
            className="w-full max-w-360px max-1080:max-w-full"
            onSubmit={handleSubmit}
            noValidate
          >
            <div className="mb-28px max-640:mb-20px max-380:mb-16px">
              <div className="flex items-center gap-10px">
                <div
                  className={cn(
                    "shrink-0 flex items-center justify-center size-34px",
                    "rounded-lg text-muted-foreground bg-muted/60 border border-solid border-glass-border/55",
                    "dark:bg-glass max-820:size-30px max-820:rounded-9px max-380:size-28px max-380:rounded-md",
                  )}
                >
                  <Lock size={16} strokeWidth={2} />
                </div>
                <h2 className="m-0 text-2xl font-bold tracking-minus-0p02em text-foreground max-820:text-xl max-380:text-lg">
                  {t("login.title")}
                </h2>
              </div>
              <p className="mx-0 mt-8px mb-0 text-sm leading-1p6 text-muted-foreground max-640:text-xs max-380:text-xs">
                {t("login.description")}
              </p>
            </div>

            <div
              className={cn(
                "mb-16px px-16px py-14px",
                "rounded-16px border border-solid border-glass-border/75 bg-glass/70",
                "transition-[border-color,box-shadow] duration-250ms ease-default",
                "max-820:px-14px max-820:py-12px max-820:rounded-xl max-380:px-12px max-380:py-10px max-380:rounded-12px",
                "max-380:mb-12px",
                isFocused &&
                  "border-hsl-215-70-60-0p4 shadow-login-input-wrap-focus dark:border-hsl-215-60-55-0p5 dark:shadow-login-input-wrap--focus-2",
              )}
            >
              <label
                htmlFor="access-token"
                className={cn(
                  "flex items-center gap-6px mb-10px",
                  "text-xs font-semibold tracking-0p08em uppercase text-muted-foreground max-380:mb-8px max-380:text-tiny",
                )}
              >
                <Key size={12} strokeWidth={2.5} />
                {t("login.tokenLabel")}
              </label>
              <div className="flex items-center gap-8px">
                <input
                  id="access-token"
                  name="access_token"
                  type={tokenVisible ? "text" : "password"}
                  value={token}
                  autoComplete="current-password"
                  autoCapitalize="off"
                  autoCorrect="off"
                  spellCheck={false}
                  disabled={isSubmitting}
                  aria-invalid={error ? "true" : "false"}
                  aria-describedby={errorText ? "access-token-error" : undefined}
                  onChange={(e) => onTokenChange(e.target.value)}
                  onFocus={() => setIsFocused(true)}
                  onBlur={() => setIsFocused(false)}
                  className={cn(
                    "h-32px min-w-0 flex-1 border-0 bg-transparent p-0",
                    "font-mono text-sm text-foreground outline-none touch-primary:text-base",
                  )}
                />
                <button
                  type="button"
                  className={cn(
                    "flex size-32px shrink-0 items-center justify-center rounded-lg text-muted-foreground",
                    "hover:bg-muted/60 hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring",
                  )}
                  aria-label={tokenVisible ? t("login.hideToken") : t("login.showToken")}
                  aria-pressed={tokenVisible}
                  title={tokenVisible ? t("login.hideToken") : t("login.showToken")}
                  onClick={() => setTokenVisible((visible) => !visible)}
                >
                  {tokenVisible ? <EyeOff size={16} /> : <Eye size={16} />}
                </button>
              </div>
            </div>

            {errorText && (
              <p
                id="access-token-error"
                role="alert"
                className={cn(
                  "mx-0 mt-0 mb-14px px-14px py-10px",
                  "rounded-lg text-sm leading-1p5 text-hsl-0-72-50 bg-hsl-0-80-50-0p06 border border-solid border-hsl-0-80-50-0p1",
                  "dark:text-hsl-0-80-68 dark:bg-hsl-0-80-50-0p1 dark:border-hsl-0-80-50-0p15",
                )}
              >
                {errorText}
              </p>
            )}

            <Button
              type="submit"
              size="lg"
              disabled={!canSubmit}
              className={cn(
                "h-46px w-full cursor-pointer gap-8px",
                "rounded-13px text-sm font-semibold",
                "transition-[transform,box-shadow,opacity] duration-200ms ease-default",
                "enabled:hover:-translate-y-1px enabled:hover:shadow-[0_var(--spacing-4px)_var(--spacing-20px)_hsl(var(--primary)/0.2)] enabled:active:translate-y-0 enabled:active:scale-[0.985] touch-primary:enabled:hover:translate-y-0 touch-primary:enabled:hover:shadow-none touch-primary:enabled:active:scale-[0.98]",
              )}
            >
              {isSubmitting ? (
                <span className="inline-block size-18px animate-spin rounded-full border-2 border-solid border-primary-foreground/30 border-t-primary-foreground motion-reduce:animate-none" />
              ) : (
                <>
                  {t("login.submit")}
                  <ArrowRight size={15} strokeWidth={2.2} />
                </>
              )}
            </Button>

            <p className="mt-16px text-center text-xs text-muted-foreground/60 max-640:text-xs max-380:mt-12px">
              {t("login.rememberHint")}
            </p>
            {isMobileShell() && (
              <Button
                type="button"
                variant="ghost"
                className="mt-8px w-full"
                onClick={requestGatewayChange}
              >
                {t("gatewayWeb.mobile.changeGateway")}
              </Button>
            )}
          </form>
        </div>
      </div>
    </main>
  );
}
