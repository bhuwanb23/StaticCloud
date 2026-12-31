import { Archive, FileArchive, Rocket, UploadCloud, X } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import type { DeploymentMetadata } from "@staticcloud/shared";
import { ApiClientError } from "../../api/client.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Progress } from "../../components/ui/progress.js";
import { cn, createIdempotencyKey, formatBytes } from "../../lib/utils.js";
import { uploadDeployment } from "../../services/deployments.js";

const MAX_ZIP_BYTES = 100 * 1024 * 1024;

function validateZip(file: File): string | null {
  const isZip =
    file.type === "application/zip" ||
    file.type === "application/x-zip-compressed" ||
    file.name.toLowerCase().endsWith(".zip");
  if (!isZip) return "Please choose a .zip archive of your built site.";
  if (file.size === 0) return "That file is empty — choose a non-empty ZIP archive.";
  if (file.size > MAX_ZIP_BYTES) {
    return `That archive is ${formatBytes(file.size)} — over the 100 MiB upload limit.`;
  }
  return null;
}

/**
 * Drag-and-drop deployment upload (Phase 7.7): client-side ZIP checks,
 * XHR upload with real progress + cancel, idempotency key per file.
 * On acceptance (202) the caller navigates to the live progress page.
 */
export function DeployPanel({
  projectId,
  onUploaded,
}: {
  projectId: string;
  onUploaded: (deployment: DeploymentMetadata) => void;
}) {
  const inputRef = useRef<HTMLInputElement>(null);
  const abortRef = useRef<AbortController | null>(null);
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [idempotencyKey, setIdempotencyKey] = useState(() =>
    createIdempotencyKey("deploy"),
  );

  const uploading = progress !== null;

  const chooseFile = (candidate: File | null) => {
    if (!candidate || uploading) return;
    const problem = validateZip(candidate);
    setError(problem);
    setFile(problem ? null : candidate);
    if (!problem) setIdempotencyKey(createIdempotencyKey("deploy"));
  };

  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    chooseFile(event.dataTransfer.files?.[0] ?? null);
  };

  const startUpload = async () => {
    if (!file) return;
    setError(null);
    setProgress(0);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      const deployment = await uploadDeployment(projectId, file, {
        idempotencyKey,
        signal: controller.signal,
        onProgress: (percent) => setProgress(percent),
      });
      onUploaded(deployment);
    } catch (caught) {
      setProgress(null);
      if (caught instanceof ApiClientError && /cancel/i.test(caught.message)) {
        setError("Upload cancelled. You can start again — nothing was published.");
      } else {
        setError(
          friendlyErrorMessage(caught, "Upload failed. Check the archive and try again."),
        );
      }
    } finally {
      abortRef.current = null;
    }
  };

  const cancelUpload = () => {
    abortRef.current?.abort();
  };

  const clearFile = () => {
    if (uploading) return;
    setFile(null);
    setError(null);
    if (inputRef.current) inputRef.current.value = "";
  };

  return (
    <section
      aria-labelledby="deploy-heading"
      className="rounded-xl border border-line bg-surface p-4"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 id="deploy-heading" className="font-display text-[15px] font-bold text-ink">
            Deploy archive
          </h2>
          <p className="mt-1 text-[13px] text-ink-muted">
            Upload a compiled static bundle to trigger a new deployment.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone="neutral">
            <Archive aria-hidden="true" /> ZIP-only
          </Badge>
          <Badge tone="neutral" className="font-mono">
            MAX_ZIP_BYTES: {formatBytes(MAX_ZIP_BYTES)}
          </Badge>
        </div>
      </div>

      <input
        ref={inputRef}
        type="file"
        accept=".zip,application/zip,application/x-zip-compressed"
        className="sr-only"
        aria-label="Choose a ZIP archive to deploy"
        onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
      />

      <div
        role="button"
        tabIndex={0}
        aria-label="Drop a ZIP archive here, or press Enter to browse"
        aria-describedby="deploy-zip-hint"
        onClick={() => !uploading && inputRef.current?.click()}
        onKeyDown={(event) => {
          if ((event.key === "Enter" || event.key === " ") && !uploading) {
            event.preventDefault();
            inputRef.current?.click();
          }
        }}
        onDragEnter={(event) => {
          event.preventDefault();
          if (!uploading) setDragging(true);
        }}
        onDragOver={(event) => event.preventDefault()}
        onDragLeave={(event) => {
          if (event.currentTarget === event.target) setDragging(false);
        }}
        onDrop={onDrop}
        className={cn(
          "mt-4 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-6 py-7 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
          dragging
            ? "border-accent bg-accent-soft"
            : "border-line-strong bg-surface-2 hover:border-accent/60 hover:bg-accent-soft/50",
        )}
      >
        <span
          className={cn(
            "flex size-10 items-center justify-center rounded-xl border border-line bg-surface transition-colors",
            dragging ? "text-accent-strong" : "text-accent-strong",
          )}
        >
          <UploadCloud className="size-6" aria-hidden="true" />
        </span>
        <span className="text-[15px] font-bold text-ink">
          Drag &amp; drop your ZIP here
        </span>
        <span id="deploy-zip-hint" className="text-[13px] text-ink-muted">
          or click to choose a file (press Enter to browse) · ZIP-only · max{" "}
          {formatBytes(MAX_ZIP_BYTES)}
        </span>
      </div>

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-danger/40 bg-danger-soft px-3.5 py-2.5 text-[13px] text-danger"
        >
          {error}
        </p>
      )}

      {uploading && (
        <div className="mt-4 space-y-2" aria-live="polite">
          <div className="flex items-center justify-between text-[13px]">
            <span className="text-ink-muted">Uploading {file?.name}…</span>
            <span className="font-mono text-[13px] text-ink">{progress}%</span>
          </div>
          <Progress
            value={progress ?? 0}
            label="Upload progress"
            tone={progress === 100 ? "success" : "accent"}
          />
          <p className="text-xs text-ink-faint">
            {progress === 100
              ? "Upload complete — the deployment is queued."
              : "Keep this tab open while the upload runs."}
          </p>
          <Button type="button" variant="secondary" size="sm" onClick={cancelUpload}>
            <X aria-hidden="true" /> Cancel upload
          </Button>
        </div>
      )}

      {file && !uploading && (
        <div className="mt-4 flex flex-wrap items-center gap-3 rounded-lg border border-line bg-surface px-4 py-3">
          <span className="flex size-9 items-center justify-center rounded-lg border border-line bg-surface-2 text-accent-strong">
            <FileArchive className="size-4" aria-hidden="true" />
          </span>
          <span className="font-mono text-[13px] text-ink">{file.name}</span>
          <Badge tone="neutral" className="font-mono">
            {formatBytes(file.size)}
          </Badge>
          <Button
            type="button"
            variant="ghost"
            size="iconSm"
            aria-label="Remove file"
            title="Remove file"
            onClick={clearFile}
          >
            <X aria-hidden="true" />
          </Button>
          <span className="flex-1" />
          <Button type="button" onClick={startUpload}>
            <Rocket aria-hidden="true" /> Deploy{" "}
            {file.name.length > 28 ? `${file.name.slice(0, 25)}…` : file.name}
          </Button>
        </div>
      )}
    </section>
  );
}
