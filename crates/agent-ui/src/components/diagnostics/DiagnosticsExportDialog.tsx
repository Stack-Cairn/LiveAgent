import "@liveagent/ui/i18n/namespaces/diagnostics";
import {
  collectHostDiagnostics,
  DIAGNOSTICS_SAVE_LABEL_KEY,
  saveDiagnosticsBundle,
} from "@liveagent/adapters/diagnostics";
import type { AppSettings } from "@liveagent/app/lib/settings";
import {
  AlertCircle,
  Archive,
  CheckCircle2,
  ChevronRight,
  Copy,
  FileText,
  Loader2,
  ShieldCheck,
} from "@liveagent/ui/components/IconSet";
import { Button } from "@liveagent/ui/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@liveagent/ui/components/ui/dialog";
import { useLocale } from "@liveagent/ui/i18n/index";
import {
  buildDiagnosticsBundle,
  type ClipboardWriter,
  copyDiagnosticsSummary,
  type DiagnosticsBundle,
  type DiagnosticsFile,
  diagnosticsFilePreview,
} from "@liveagent/ui/lib/diagnostics/bundle";
import { recentProbeResults } from "@liveagent/ui/lib/diagnostics/probeResults";
import { getDiagnosticsCapture } from "@liveagent/ui/lib/diagnostics/recentErrors";
import { REDACTION_CATEGORIES, totalRedactions } from "@liveagent/ui/lib/diagnostics/redact";
import { cn } from "@liveagent/ui/lib/shared/utils";
import { useEffect, useId, useMemo, useRef, useState } from "react";

function formatDiagnosticsSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function format(template: string, values: Record<string, string | number>): string {
  return template.replace(/\{(\w+)\}/g, (match, key: string) =>
    key in values ? String(values[key]) : match,
  );
}

/**
 * One file of the bundle: a button row (path and size) that opens the redacted
 * content underneath. The content is rendered only while the row is open.
 */
function DiagnosticsFileRow(props: {
  file: DiagnosticsFile;
  expanded: boolean;
  onToggle: () => void;
  contentId: string;
}) {
  const { file, expanded, onToggle, contentId } = props;
  return (
    <li className="min-w-0">
      <button
        type="button"
        aria-expanded={expanded}
        aria-controls={expanded ? contentId : undefined}
        onClick={onToggle}
        className="flex w-full min-w-0 items-start gap-2 px-3 py-1.5 text-left text-xs hover:bg-accent/50 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        data-testid="diagnostics-file-toggle"
        data-file-path={file.path}
      >
        <ChevronRight
          aria-hidden="true"
          className={cn(
            "mt-0.5 size-3 shrink-0 text-muted-foreground transition-transform",
            expanded && "rotate-90",
          )}
        />
        <FileText aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <span className="min-w-0 flex-1 break-all font-mono text-tiny">{file.path}</span>
        <span className="shrink-0 tabular-nums text-muted-foreground">
          {formatDiagnosticsSize(file.bytes)}
        </span>
      </button>
      {expanded ? <DiagnosticsFileContent file={file} id={contentId} /> : null}
    </li>
  );
}

function DiagnosticsFileContent(props: { file: DiagnosticsFile; id: string }) {
  const { t } = useLocale();
  const { file, id } = props;
  const preview = useMemo(() => diagnosticsFilePreview(file), [file]);
  return (
    <div id={id} className="min-w-0 space-y-1 px-3 pb-2" data-testid="diagnostics-file-content">
      {preview.clipped !== "none" ? (
        <p
          className="text-tiny leading-4 text-muted-foreground"
          data-testid="diagnostics-file-clipped"
        >
          {format(
            t(
              preview.clipped === "tail"
                ? "diagnostics.fileClippedTail"
                : "diagnostics.fileClippedHead",
            ),
            {
              shown: formatDiagnosticsSize(new TextEncoder().encode(preview.text).length),
              total: formatDiagnosticsSize(file.bytes),
            },
          )}
        </p>
      ) : null}
      <section
        aria-label={file.path}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: Keyboard users must be able to scroll the file content.
        tabIndex={0}
        className="max-h-64 min-w-0 overflow-auto rounded-md bg-muted/50 px-2 py-1.5 focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-ring"
      >
        <pre className="whitespace-pre-wrap break-all font-mono text-tiny leading-4 text-foreground/90">
          {preview.text || t("diagnostics.fileEmpty")}
        </pre>
      </section>
    </div>
  );
}

type Phase =
  | { kind: "collecting" }
  | { kind: "failed"; error: string }
  | { kind: "ready"; bundle: DiagnosticsBundle };

type Notice = { tone: "ok" | "error"; text: string } | null;

export type DiagnosticsExportDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  settings: AppSettings;
  /** Injected in tests; defaults to the browser clipboard. */
  clipboard?: ClipboardWriter;
  now?: () => Date;
};

/**
 * Collects a redacted diagnostics bundle and shows it before anything is
 * saved: the file list, where every row opens to the exact redacted text that
 * goes into the zip (long files are clipped in the view only), and the tally
 * of what redaction removed. Saving is a separate step (desktop: native
 * dialog, browser: download); nothing is uploaded.
 */
export function DiagnosticsExportDialog(props: DiagnosticsExportDialogProps) {
  const { t } = useLocale();
  const { open, onOpenChange, clipboard, now } = props;
  const [phase, setPhase] = useState<Phase>({ kind: "collecting" });
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<Notice>(null);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const contentIdPrefix = useId();
  const settingsRef = useRef(props.settings);
  settingsRef.current = props.settings;

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setPhase({ kind: "collecting" });
    setNotice(null);
    setExpanded(new Set());
    void (async () => {
      try {
        const facts = await collectHostDiagnostics();
        const capture = getDiagnosticsCapture();
        const bundle = buildDiagnosticsBundle({
          ...facts,
          generatedAt: now?.() ?? new Date(),
          settings: settingsRef.current,
          recentErrors: capture?.errors() ?? [],
          appLog: capture?.log() ?? [],
          probeResults: recentProbeResults(),
        });
        if (!cancelled) setPhase({ kind: "ready", bundle });
      } catch (error) {
        if (!cancelled)
          setPhase({
            kind: "failed",
            error: error instanceof Error ? error.message : String(error),
          });
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, now]);

  const bundle = phase.kind === "ready" ? phase.bundle : null;
  const totalBytes = bundle?.files.reduce((sum, file) => sum + file.bytes, 0) ?? 0;
  const redactionRows = bundle
    ? REDACTION_CATEGORIES.filter((category) => bundle.redactions[category] > 0)
    : [];

  const toggleFile = (path: string) =>
    setExpanded((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  const save = async () => {
    if (!bundle) return;
    setSaving(true);
    setNotice(null);
    try {
      const result = await saveDiagnosticsBundle(bundle);
      if (result.status === "saved") {
        setNotice({
          tone: "ok",
          text: result.location
            ? `${t("diagnostics.saved")}: ${result.location}`
            : t("diagnostics.saved"),
        });
      }
    } catch (error) {
      setNotice({
        tone: "error",
        text: format(t("diagnostics.saveFailed"), {
          error: error instanceof Error ? error.message : String(error),
        }),
      });
    } finally {
      setSaving(false);
    }
  };

  const copy = async () => {
    if (!bundle) return;
    try {
      const copied = await copyDiagnosticsSummary(bundle, clipboard);
      setNotice(
        copied
          ? { tone: "ok", text: t("diagnostics.summaryCopied") }
          : { tone: "error", text: t("diagnostics.copyFailed") },
      );
    } catch {
      setNotice({ tone: "error", text: t("diagnostics.copyFailed") });
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="flex max-h-[min(720px,calc(100dvh-32px))] max-w-xl flex-col"
        layout="fullscreen-mobile"
        data-testid="diagnostics-dialog"
      >
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <Archive className="size-4 text-muted-foreground" />
            {t("diagnostics.title")}
          </DialogTitle>
          <DialogDescription>{t("diagnostics.description")}</DialogDescription>
        </DialogHeader>
        <DialogBody className="space-y-4 px-5 pb-4">
          {phase.kind === "collecting" ? (
            <div
              className="flex items-center gap-2 py-6 text-xs text-muted-foreground"
              role="status"
            >
              <Loader2 className="size-3.5 animate-spin" />
              {t("diagnostics.collecting")}
            </div>
          ) : null}
          {phase.kind === "failed" ? (
            <div
              className="flex items-start gap-2 rounded-lg bg-destructive/10 px-3 py-2 text-xs text-destructive"
              role="alert"
            >
              <AlertCircle className="mt-0.5 size-3.5 shrink-0" />
              {format(t("diagnostics.collectFailed"), { error: phase.error })}
            </div>
          ) : null}
          {bundle ? (
            <>
              <section className="space-y-2" aria-labelledby="diagnostics-files-heading">
                <div className="flex items-baseline justify-between gap-2">
                  <h3
                    id="diagnostics-files-heading"
                    className="text-xs font-medium text-foreground"
                  >
                    {t("diagnostics.files")}
                  </h3>
                  <span className="text-tiny text-muted-foreground">
                    {format(t("diagnostics.fileCount"), {
                      count: bundle.files.length,
                      size: formatDiagnosticsSize(totalBytes),
                    })}
                  </span>
                </div>
                <ul
                  className="min-w-0 divide-y divide-border/50 overflow-hidden rounded-lg bg-settings-tile"
                  data-testid="diagnostics-file-list"
                >
                  {bundle.files.map((file, index) => (
                    <DiagnosticsFileRow
                      key={file.path}
                      file={file}
                      expanded={expanded.has(file.path)}
                      onToggle={() => toggleFile(file.path)}
                      contentId={`${contentIdPrefix}-file-${index}`}
                    />
                  ))}
                </ul>
                <p className="text-tiny leading-4 text-muted-foreground">
                  {t("diagnostics.filesHint")}
                </p>
              </section>
              <section className="space-y-2" aria-labelledby="diagnostics-redactions-heading">
                <div className="flex items-baseline justify-between gap-2">
                  <h3
                    id="diagnostics-redactions-heading"
                    className="flex items-center gap-1.5 text-xs font-medium text-foreground"
                  >
                    <ShieldCheck className="size-3.5 text-success" />
                    {t("diagnostics.redactions")}
                  </h3>
                  {redactionRows.length > 0 ? (
                    <span className="text-tiny text-muted-foreground">
                      {format(t("diagnostics.redactionsTotal"), {
                        count: totalRedactions(bundle.redactions),
                      })}
                    </span>
                  ) : null}
                </div>
                {redactionRows.length > 0 ? (
                  <ul
                    className="grid gap-x-4 gap-y-1 rounded-lg bg-settings-tile px-3 py-2 text-xs sm:grid-cols-2"
                    data-testid="diagnostics-redactions"
                  >
                    {redactionRows.map((category) => (
                      <li key={category} className="flex items-center justify-between gap-2">
                        <span className="text-muted-foreground">
                          {t(`diagnostics.redaction.${category}`)}
                        </span>
                        <span className="tabular-nums text-foreground">
                          {bundle.redactions[category]}
                        </span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <p className="text-xs text-muted-foreground">{t("diagnostics.redactionsNone")}</p>
                )}
                <p className="text-tiny leading-4 text-muted-foreground">
                  {t("diagnostics.excluded")}
                </p>
              </section>
            </>
          ) : null}
        </DialogBody>
        <DialogFooter className="items-center border-t border-border/60 max-[820px]:flex-row">
          <output
            aria-live="polite"
            className={cn(
              "mr-auto flex min-w-0 items-center gap-1.5 truncate text-xs",
              notice?.tone === "ok" && "text-success",
              notice?.tone === "error" && "text-destructive",
            )}
          >
            {notice?.tone === "ok" ? <CheckCircle2 className="size-3.5 shrink-0" /> : null}
            {notice ? <span className="truncate">{notice.text}</span> : null}
          </output>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={!bundle}
            onClick={() => void copy()}
            data-testid="diagnostics-copy-summary"
          >
            <Copy className="size-3.5" />
            {t("diagnostics.copySummary")}
          </Button>
          <Button
            type="button"
            size="sm"
            disabled={!bundle || saving}
            onClick={() => void save()}
            data-testid="diagnostics-save"
          >
            {saving ? <Loader2 className="size-3.5 animate-spin" /> : null}
            {saving ? t("diagnostics.saving") : t(DIAGNOSTICS_SAVE_LABEL_KEY)}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
