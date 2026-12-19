import { FileArchive, UploadCloud, X } from "lucide-react";
import { useRef, useState, type DragEvent } from "react";
import type { DeploymentMetadata } from "@staticcloud/shared";
import { ApiClientError } from "../../api/client.js";
import { friendlyErrorMessage } from "../../components/feedback/error-state.js";
import { Button } from "../../components/ui/button.js";
import { Progress } from "../../components/ui/progress.js";
import { cn, createIdempotencyKey, formatBytes } from "../../lib/utils.js";
import { uploadDeployment } from "../../services/deployments.js";

const MAX_ZIP_BYTES = 100 * 1024 * 1024;
const ZIP_HINT =
  "ZIP archive up to 100 MiB · your built site output (dist/, build/, out/…)";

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
      className="rounded-xl border border-line bg-surface p-5 shadow-card"
    >
      <h2 id="deploy-heading" className="text-sm font-semibold text-ink">
        Deploy a new release
      </h2>
      <p className="mt-1 text-sm text-ink-muted">
        Upload a ZIP of your built site. It is validated, extracted and published as a new
        release.
      </p>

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
          "mt-4 flex cursor-pointer flex-col items-center justify-center gap-2 rounded-lg border-2 border-dashed px-6 py-10 text-center transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
          dragging
            ? "border-accent bg-accent-soft"
            : "border-line-strong bg-surface-2 hover:border-accent/60 hover:bg-accent-soft/50",
        )}
      >
        <span
          className={cn(
            "flex size-12 items-center justify-center rounded-full transition-colors",
            dragging ? "bg-accent text-on-accent" : "bg-accent-soft text-accent-strong",
          )}
        >
          {file && !uploading ? (
            <FileArchive className="size-6" aria-hidden="true" />
          ) : (
            <UploadCloud className="size-6" aria-hidden="true" />
          )}
        </span>
        {file ? (
          <span className="text-sm text-ink">
            <span className="font-medium">{file.name}</span>{" "}
            <span className="text-ink-faint">({formatBytes(file.size)})</span>
            {!uploading && (
              <span className="block text-xs text-ink-muted">
                Click or drop to replace
              </span>
            )}
          </span>
        ) : (
          <span className="text-sm text-ink">
            <span className="font-medium text-accent-strong">
              Drag &amp; drop your ZIP here
            </span>{" "}
            or click to browse
          </span>
        )}
        <span id="deploy-zip-hint" className="text-xs text-ink-faint">
          {ZIP_HINT}
        </span>
      </div>

      {error && (
        <p
          role="alert"
          className="mt-3 rounded-lg border border-danger/40 bg-danger-soft px-3.5 py-2.5 text-sm text-danger"
        >
          {error}
        </p>
      )}

      {uploading && (
        <div className="mt-4 space-y-2" aria-live="polite">
          <div className="flex items-center justify-between text-sm">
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
        <div className="mt-4 flex flex-wrap items-center gap-2">
          <Button type="button" onClick={startUpload}>
            <UploadCloud aria-hidden="true" /> Deploy{" "}
            {file.name.length > 28 ? `${file.name.slice(0, 25)}…` : file.name}
          </Button>
          <Button type="button" variant="ghost" onClick={clearFile}>
            Remove file
          </Button>
        </div>
      )}
    </section>
  );
}
