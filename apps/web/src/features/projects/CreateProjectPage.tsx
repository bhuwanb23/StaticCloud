import {
  ArrowLeft,
  ArrowRight,
  Check,
  ChevronLeft,
  Globe,
  Lock,
  Rocket,
  Users,
} from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  isReservedProjectSlug,
  projectSlugSchema,
  type CachePreset,
  type ProjectVisibility,
} from "@staticcloud/shared";
import { ApiClientError } from "../../api/client.js";
import {
  fieldErrorsOf,
  friendlyErrorMessage,
} from "../../components/feedback/error-state.js";
import { useToast } from "../../components/feedback/toast.js";
import { Badge } from "../../components/ui/badge.js";
import { Button } from "../../components/ui/button.js";
import { Field } from "../../components/ui/field.js";
import { Input, NativeSelect, Textarea } from "../../components/ui/input.js";
import { Switch } from "../../components/ui/switch.js";
import { VISIBILITY_META } from "../../lib/status.js";
import { cn, createIdempotencyKey, slugify } from "../../lib/utils.js";
import {
  createProject,
  updateProjectConfig,
  type CreateProjectBody,
} from "../../services/projects.js";

const STEPS = [
  { key: "details", label: "Details" },
  { key: "hosting", label: "Hosting" },
  { key: "review", label: "Review" },
] as const;

type StepKey = (typeof STEPS)[number]["key"];

type FormState = {
  name: string;
  slug: string;
  slugTouched: boolean;
  description: string;
  framework: string;
  visibility: ProjectVisibility;
  entryPoint: string;
  spaFallback: boolean;
  directoryIndex: boolean;
  compression: boolean;
  cachePreset: CachePreset;
};

const INITIAL: FormState = {
  name: "",
  slug: "",
  slugTouched: false,
  description: "",
  framework: "",
  visibility: "public",
  entryPoint: "index.html",
  spaFallback: true,
  directoryIndex: true,
  compression: true,
  cachePreset: "standard",
};

const CACHE_PRESET_HELP: Record<CachePreset, string> = {
  standard: "Platform defaults — revalidation-friendly caching (Phase 3 behavior).",
  conservative: "Short-lived caching; safest for frequently updated content.",
  optimized: "Long-lived immutable caching for fingerprinted build assets.",
};

const VISIBILITY_ICONS: Record<ProjectVisibility, typeof Globe> = {
  public: Globe,
  authenticated: Lock,
  restricted: Users,
};

function entryPointValid(value: string): boolean {
  const trimmed = value.trim();
  if (
    !trimmed ||
    trimmed.startsWith("/") ||
    trimmed.includes("\\") ||
    trimmed.includes("\0")
  )
    return false;
  return trimmed
    .split("/")
    .every((segment) => segment !== "" && segment !== "." && segment !== "..");
}

function SwitchRow({
  label,
  hint,
  checked,
  onCheckedChange,
}: {
  label: string;
  hint: string;
  checked: boolean;
  onCheckedChange: (value: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border border-line bg-surface-2 px-4 py-3">
      <div>
        <p className="text-sm font-medium text-ink">{label}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{hint}</p>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={label}
        className="mt-0.5"
      />
    </div>
  );
}

export function CreateProjectPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const [stepIndex, setStepIndex] = useState(0);
  const [form, setForm] = useState<FormState>(INITIAL);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKeyRef = useRef(createIdempotencyKey("project"));

  const step: StepKey = STEPS[stepIndex]?.key ?? "details";

  const update = (patch: Partial<FormState>) => {
    setForm((current) => {
      const next = { ...current, ...patch };
      if (patch.name !== undefined && !current.slugTouched) {
        next.slug = slugify(patch.name);
      }
      return next;
    });
  };

  const validateDetails = (): boolean => {
    const errors: Record<string, string> = {};
    if (!form.name.trim()) errors.name = "Give your project a name";
    const slug = form.slug.trim();
    if (!slug) errors.slug = "Choose a URL slug (we suggested one from the name)";
    else if (!projectSlugSchema.safeParse(slug).success) {
      errors.slug =
        "Lowercase letters, numbers and single hyphens only (max 63 characters)";
    } else if (isReservedProjectSlug(slug)) {
      errors.slug = `"${slug}" is reserved for platform routes — pick another`;
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const validateHosting = (): boolean => {
    const errors: Record<string, string> = {};
    if (!entryPointValid(form.entryPoint)) {
      errors.entryPoint = "Use a safe relative path like index.html or app/main.html";
    }
    setFieldErrors(errors);
    return Object.keys(errors).length === 0;
  };

  const nextStep = () => {
    if (step === "details" && !validateDetails()) return;
    if (step === "hosting" && !validateHosting()) return;
    setSubmitError(null);
    setStepIndex((value) => Math.min(STEPS.length - 1, value + 1));
  };

  const buildBody = (): CreateProjectBody => ({
    name: form.name.trim(),
    slug: form.slug.trim(),
    ...(form.description.trim() ? { description: form.description.trim() } : {}),
    ...(form.framework.trim() ? { framework: form.framework.trim() } : {}),
    hosting: {
      entryPoint: form.entryPoint.trim(),
      spaFallback: form.spaFallback,
      directoryIndex: form.directoryIndex,
      compression: form.compression,
      cachePreset: form.cachePreset,
    },
  });

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (step !== "review") {
      nextStep();
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    setFieldErrors({});
    try {
      const result = await createProject(buildBody(), idempotencyKeyRef.current);
      // The create contract has no visibility field (platform default is
      // "public"); apply anything else through the config endpoint,
      // revision-guarded by the just-created record.
      if (form.visibility !== "public") {
        try {
          await updateProjectConfig(
            result.project.id,
            { visibility: form.visibility },
            result.project.revision,
          );
        } catch {
          toast.error(
            "Project created, visibility not applied",
            `Set “${VISIBILITY_META[form.visibility].label}” visibility in the workspace under Settings → Visibility.`,
          );
        }
      }
      toast.success(
        result.replayed ? "Project already existed" : "Project created",
        `${result.project.name} is ready for its first deployment.`,
      );
      navigate(`/admin/projects/${result.project.id}`);
    } catch (caught) {
      const serverFields = fieldErrorsOf(caught);
      const message = friendlyErrorMessage(caught);
      const slugProblem =
        serverFields.slug ??
        (caught instanceof ApiClientError && /slug/i.test(caught.message)
          ? caught.message
          : undefined);
      if (slugProblem) {
        setFieldErrors({ slug: slugProblem });
        setStepIndex(0);
        setSubmitError("That slug can't be used — pick a different one.");
      } else {
        setSubmitError(message);
        setFieldErrors(serverFields);
      }
      // A fresh attempt after fixing fields needs a fresh key only when the
      // payload changes; keeping the same key makes retries safe replays.
      idempotencyKeyRef.current = createIdempotencyKey("project");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="mx-auto w-full max-w-3xl space-y-6 animate-fade-in">
      <div>
        <Link
          to="/admin/projects"
          className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring rounded-md outline-none"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> All projects
        </Link>
        <h1 className="mt-3 text-2xl font-semibold tracking-tight text-ink">
          Create project
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Three quick steps — your site will live at{" "}
          <span className="font-mono text-ink">/sites/{form.slug.trim() || "…"}/</span>
        </p>
      </div>

      <ol className="flex items-center gap-2" aria-label="Creation steps">
        {STEPS.map((item, index) => {
          const state =
            index < stepIndex ? "done" : index === stepIndex ? "current" : "upcoming";
          return (
            <li key={item.key} className="flex flex-1 items-center gap-2">
              <span
                aria-current={state === "current" ? "step" : undefined}
                className={cn(
                  "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold transition-colors",
                  state === "done" && "bg-success-solid text-white",
                  state === "current" && "bg-accent-solid text-on-accent shadow-glow",
                  state === "upcoming" &&
                    "border border-line bg-surface-2 text-ink-faint",
                )}
              >
                {state === "done" ? (
                  <Check className="size-4" aria-hidden="true" />
                ) : (
                  index + 1
                )}
              </span>
              <span
                className={cn(
                  "text-sm font-medium",
                  state === "current" ? "text-ink" : "text-ink-faint",
                )}
              >
                {item.label}
              </span>
              {index < STEPS.length - 1 && (
                <span className="mx-1 h-px flex-1 bg-line" aria-hidden="true" />
              )}
            </li>
          );
        })}
      </ol>

      <form
        onSubmit={handleSubmit}
        noValidate
        className="rounded-xl border border-line bg-surface p-6 shadow-card sm:p-7"
      >
        {submitError && (
          <p
            role="alert"
            className="mb-5 rounded-lg border border-danger/40 bg-danger-soft px-4 py-3 text-sm text-danger"
          >
            {submitError}
          </p>
        )}

        {step === "details" && (
          <div className="space-y-5 animate-fade-in" key="details">
            <Field
              label="Project name"
              htmlFor="create-name"
              error={fieldErrors.name}
              required
            >
              <Input
                id="create-name"
                autoFocus
                value={form.name}
                onChange={(event) => update({ name: event.target.value })}
                placeholder="e.g. Marketing site"
                maxLength={120}
                aria-invalid={Boolean(fieldErrors.name)}
              />
            </Field>
            <Field
              label="URL slug"
              htmlFor="create-slug"
              hint={
                form.slug.trim()
                  ? `Your site will be served at /sites/${form.slug.trim()}/`
                  : "Lowercase letters, numbers and hyphens. Reserved platform names are rejected."
              }
              error={fieldErrors.slug}
              required
            >
              <div className="flex items-center gap-2">
                <span className="font-mono text-sm text-ink-faint">/sites/</span>
                <Input
                  id="create-slug"
                  value={form.slug}
                  onChange={(event) =>
                    update({
                      slug: event.target.value.trim().toLowerCase(),
                      slugTouched: true,
                    })
                  }
                  placeholder="marketing-site"
                  maxLength={63}
                  className="font-mono"
                  aria-invalid={Boolean(fieldErrors.slug)}
                />
              </div>
            </Field>
            <Field
              label="Description"
              htmlFor="create-description"
              hint="Optional — shown in lists and search."
            >
              <Textarea
                id="create-description"
                value={form.description}
                onChange={(event) => update({ description: event.target.value })}
                placeholder="What is this site? (optional)"
                maxLength={1000}
              />
            </Field>
            <Field
              label="Framework label"
              htmlFor="create-framework"
              hint="Optional label for your build tool (e.g. vite, astro). Purely informational."
            >
              <Input
                id="create-framework"
                value={form.framework}
                onChange={(event) => update({ framework: event.target.value })}
                placeholder="e.g. vite"
                maxLength={50}
              />
            </Field>
          </div>
        )}

        {step === "hosting" && (
          <div className="space-y-5 animate-fade-in" key="hosting">
            <fieldset>
              <legend className="text-sm font-medium text-ink">
                Website visibility{" "}
                <span className="text-danger" aria-hidden="true">
                  *
                </span>
              </legend>
              <p className="mt-1 text-xs text-ink-faint">
                Who can visit the published site.
              </p>
              <div
                className="mt-3 grid gap-2 sm:grid-cols-3"
                role="radiogroup"
                aria-label="Website visibility"
              >
                {(Object.keys(VISIBILITY_META) as ProjectVisibility[]).map(
                  (visibility) => {
                    const meta = VISIBILITY_META[visibility];
                    const Icon = VISIBILITY_ICONS[visibility];
                    const selected = form.visibility === visibility;
                    return (
                      <button
                        key={visibility}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => update({ visibility })}
                        className={cn(
                          "rounded-lg border p-3.5 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                          selected
                            ? "border-accent bg-accent-soft shadow-glow"
                            : "border-line bg-surface-2 hover:border-line-strong",
                        )}
                      >
                        <span className="flex items-center gap-2 text-sm font-medium text-ink">
                          <Icon
                            className={cn(
                              "size-4",
                              selected ? "text-accent-strong" : "text-ink-muted",
                            )}
                            aria-hidden="true"
                          />
                          {meta.label}
                        </span>
                        <span className="mt-1 block text-xs leading-relaxed text-ink-muted">
                          {meta.description}
                        </span>
                      </button>
                    );
                  },
                )}
              </div>
            </fieldset>

            <Field
              label="Entry point"
              htmlFor="create-entry"
              hint="Release-relative file served for “/”. Default index.html."
              error={fieldErrors.entryPoint}
              required
            >
              <Input
                id="create-entry"
                value={form.entryPoint}
                onChange={(event) => update({ entryPoint: event.target.value })}
                className="font-mono"
                aria-invalid={Boolean(fieldErrors.entryPoint)}
              />
            </Field>

            <div className="space-y-2">
              <SwitchRow
                label="SPA fallback"
                hint="Unknown paths fall back to the entry point — ideal for client-side routing."
                checked={form.spaFallback}
                onCheckedChange={(value) => update({ spaFallback: value })}
              />
              <SwitchRow
                label="Directory index"
                hint="Serve index.html automatically for directory URLs."
                checked={form.directoryIndex}
                onCheckedChange={(value) => update({ directoryIndex: value })}
              />
              <SwitchRow
                label="Compression"
                hint="Serve precompressed variants where available (gzip/brotli)."
                checked={form.compression}
                onCheckedChange={(value) => update({ compression: value })}
              />
            </div>

            <Field
              label="Cache preset"
              htmlFor="create-cache"
              hint={CACHE_PRESET_HELP[form.cachePreset]}
            >
              <NativeSelect
                id="create-cache"
                value={form.cachePreset}
                onChange={(event) =>
                  update({ cachePreset: event.target.value as CachePreset })
                }
              >
                <option value="standard">Standard</option>
                <option value="conservative">Conservative</option>
                <option value="optimized">Optimized</option>
              </NativeSelect>
            </Field>
          </div>
        )}

        {step === "review" && (
          <div className="space-y-5 animate-fade-in" key="review">
            <dl className="grid gap-x-6 gap-y-4 sm:grid-cols-2">
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Name
                </dt>
                <dd className="mt-1 text-sm font-medium text-ink">{form.name}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Live path
                </dt>
                <dd className="mt-1 font-mono text-sm text-ink">
                  /sites/{form.slug.trim()}/
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Visibility
                </dt>
                <dd className="mt-1">
                  <Badge tone={VISIBILITY_META[form.visibility].tone} dot>
                    {VISIBILITY_META[form.visibility].label}
                  </Badge>
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Framework
                </dt>
                <dd className="mt-1 text-sm text-ink">{form.framework.trim() || "—"}</dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Entry point
                </dt>
                <dd className="mt-1 font-mono text-sm text-ink">
                  {form.entryPoint.trim()}
                </dd>
              </div>
              <div>
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Cache preset
                </dt>
                <dd className="mt-1 text-sm capitalize text-ink">{form.cachePreset}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                  Hosting features
                </dt>
                <dd className="mt-1.5 flex flex-wrap gap-1.5">
                  <Badge
                    tone={form.spaFallback ? "accent" : "neutral"}
                    dot={form.spaFallback}
                  >
                    SPA fallback {form.spaFallback ? "on" : "off"}
                  </Badge>
                  <Badge
                    tone={form.directoryIndex ? "accent" : "neutral"}
                    dot={form.directoryIndex}
                  >
                    Directory index {form.directoryIndex ? "on" : "off"}
                  </Badge>
                  <Badge
                    tone={form.compression ? "accent" : "neutral"}
                    dot={form.compression}
                  >
                    Compression {form.compression ? "on" : "off"}
                  </Badge>
                </dd>
              </div>
              {form.description.trim() && (
                <div className="sm:col-span-2">
                  <dt className="text-xs font-medium uppercase tracking-wide text-ink-faint">
                    Description
                  </dt>
                  <dd className="mt-1 text-sm text-ink-muted">
                    {form.description.trim()}
                  </dd>
                </div>
              )}
            </dl>
            <p className="rounded-lg border border-line bg-surface-2 px-4 py-3 text-xs leading-relaxed text-ink-muted">
              {form.visibility !== "public"
                ? "Visibility is applied right after creation and can be changed later in project settings (workspace → Settings → Visibility)."
                : "Creation is idempotent — if this request is retried, the platform replays the same project instead of creating a duplicate."}
            </p>
          </div>
        )}

        <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-line pt-5">
          <Button
            type="button"
            variant="ghost"
            disabled={stepIndex === 0 || submitting}
            onClick={() => setStepIndex((value) => Math.max(0, value - 1))}
          >
            <ChevronLeft aria-hidden="true" /> Back
          </Button>
          {step !== "review" ? (
            <Button type="button" onClick={nextStep}>
              Continue <ArrowRight aria-hidden="true" />
            </Button>
          ) : (
            <Button type="submit" loading={submitting} size="lg">
              <Rocket aria-hidden="true" /> Create project
            </Button>
          )}
        </div>
      </form>
    </div>
  );
}
