import {
  AlertCircle,
  ArrowLeft,
  ArrowRight,
  Check,
  Globe,
  Lock,
  ShieldCheck,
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
  { key: "details", label: "Details", sublabel: "Name, path & framework" },
  { key: "hosting", label: "Hosting", sublabel: "Visibility, switches & cache" },
  { key: "review", label: "Review", sublabel: "Confirm & create project" },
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

const CACHE_PRESET_LABELS: Record<CachePreset, string> = {
  standard: "Standard — Balanced edge TTL + immutable assets",
  conservative: "Conservative — Short-lived, revalidate often",
  optimized: "Optimized — Long-lived caching for fingerprinted assets",
};

const VISIBILITY_ICONS: Record<ProjectVisibility, typeof Globe> = {
  public: Globe,
  authenticated: Lock,
  restricted: Users,
};

const STEP_HEADINGS: Record<StepKey, { title: string; sub: string }> = {
  details: {
    title: "Project details",
    sub: "Set the display name, edge URL path, and build framework.",
  },
  hosting: {
    title: "Hosting configuration",
    sub: "Control access visibility, entry routing, and edge caching behavior.",
  },
  review: {
    title: "Review & create",
    sub: "Verify your project settings before provisioning on the edge.",
  },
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
    <div className="flex items-center justify-between gap-4 py-3.5">
      <div>
        <p className="text-sm font-medium text-ink">{label}</p>
        <p className="mt-0.5 text-xs leading-relaxed text-ink-muted">{hint}</p>
      </div>
      <Switch
        checked={checked}
        onCheckedChange={onCheckedChange}
        aria-label={label}
        className="shrink-0"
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
  const slug = form.slug.trim();
  const slugValid =
    slug !== "" &&
    projectSlugSchema.safeParse(slug).success &&
    !isReservedProjectSlug(slug);
  const slugReserved = slug !== "" && isReservedProjectSlug(slug);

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
    const slugValue = form.slug.trim();
    if (!slugValue) errors.slug = "Choose a URL slug (we suggested one from the name)";
    else if (!projectSlugSchema.safeParse(slugValue).success) {
      errors.slug =
        "Lowercase letters, numbers and single hyphens only (max 63 characters)";
    } else if (isReservedProjectSlug(slugValue)) {
      errors.slug = `"${slugValue}" is reserved for platform routes — pick another`;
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

  const heading = STEP_HEADINGS[step];
  const enabledFeatures = [
    ...(form.spaFallback ? ["SPA fallback"] : []),
    ...(form.directoryIndex ? ["Directory index"] : []),
    ...(form.compression ? ["Compression"] : []),
  ];

  const reviewRow = (label: string, value: React.ReactNode) => (
    <div className="grid grid-cols-[130px_1fr] gap-4 px-4 py-3 sm:grid-cols-[200px_1fr]">
      <dt className="text-sm text-ink-muted">{label}</dt>
      <dd className="min-w-0 text-sm font-medium text-ink">{value}</dd>
    </div>
  );

  const railRow = (label: string, value: React.ReactNode, mono = false) => (
    <div className="flex items-center justify-between gap-3 border-b border-line py-3 last:border-b-0">
      <span className="text-sm text-ink-muted">{label}</span>
      <span
        className={cn(
          "truncate text-sm font-medium text-ink",
          mono && "font-mono text-xs",
        )}
      >
        {value}
      </span>
    </div>
  );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-5 animate-fade-in">
      <div>
        <Link
          to="/admin/projects"
          className="inline-flex items-center gap-1.5 text-sm text-ink-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring rounded-md outline-none"
        >
          <ArrowLeft className="size-4" aria-hidden="true" /> All projects
        </Link>
        <h1 className="mt-3 font-display text-[28px] font-bold leading-tight tracking-tight text-ink">
          Create project
        </h1>
        <p className="mt-1 text-sm text-ink-muted">
          Provision a new static site with custom edge routing, visibility controls, and
          caching.
        </p>
      </div>

      <ol className="flex items-stretch gap-2 sm:gap-3" aria-label="Creation steps">
        {STEPS.map((item, index) => {
          const state =
            index < stepIndex ? "done" : index === stepIndex ? "current" : "upcoming";
          return (
            <li key={item.key} className="flex-1">
              <div
                aria-current={state === "current" ? "step" : undefined}
                className={cn(
                  "flex h-full items-center gap-3 rounded-lg px-3.5 py-3",
                  state === "current" && "border border-line bg-surface shadow-card",
                  state !== "current" && "border border-transparent",
                )}
              >
                <span
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-semibold",
                    state === "done" && "bg-lime text-on-lime",
                    state === "current" &&
                      "bg-ink font-display font-bold text-white dark:bg-lime dark:text-on-lime",
                    state === "upcoming" && "bg-surface-2 text-ink-faint",
                  )}
                >
                  {state === "done" ? (
                    <Check className="size-4" aria-hidden="true" />
                  ) : (
                    index + 1
                  )}
                </span>
                <span className="min-w-0">
                  <span
                    className={cn(
                      "block truncate text-sm font-semibold",
                      state === "current" ? "text-ink" : "text-ink-muted",
                    )}
                  >
                    {item.label}
                  </span>
                  <span className="hidden truncate text-xs text-ink-faint sm:block">
                    {item.sublabel}
                  </span>
                </span>
              </div>
            </li>
          );
        })}
      </ol>

      <form
        onSubmit={handleSubmit}
        noValidate
        className="grid items-start gap-5 lg:grid-cols-12"
      >
        <section className="flex flex-col rounded-xl border border-line bg-surface lg:col-span-8">
          <header className="flex items-start justify-between gap-3 border-b border-line px-6 py-5">
            <div>
              <h2 className="font-display text-[16px] font-bold text-ink">
                {heading.title}
              </h2>
              <p className="mt-0.5 text-sm text-ink-muted">{heading.sub}</p>
            </div>
            <span className="whitespace-nowrap pt-1 text-sm tabular-nums text-ink-faint">
              Step {stepIndex + 1} of 3
            </span>
          </header>

          <div className="px-6 py-5">
            {submitError && (
              <p
                role="alert"
                className="mb-5 rounded-md border border-danger bg-danger-container p-3.5 text-sm text-on-danger-container"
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
                    className="h-11"
                    aria-invalid={Boolean(fieldErrors.name)}
                  />
                </Field>

                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="create-slug" className="text-sm font-medium text-ink">
                      URL slug
                      <span className="ml-1 text-danger" aria-hidden="true">
                        *
                      </span>
                    </label>
                    {slug !== "" && (
                      <span
                        className={cn(
                          "inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium",
                          slugValid
                            ? "border-lime/70 bg-accent-soft text-accent-strong"
                            : "border-warning/50 bg-warning-soft text-warning",
                        )}
                      >
                        <span
                          className={cn(
                            "size-1.5 rounded-full",
                            slugValid ? "bg-lime" : "bg-amber",
                          )}
                          aria-hidden="true"
                        />
                        {slugValid ? "Available" : slugReserved ? "Reserved" : "Invalid"}
                      </span>
                    )}
                  </div>
                  <div
                    className={cn(
                      "flex h-11 items-center gap-2 rounded-md border bg-surface-2 px-3.5 transition-colors focus-within:bg-surface focus-within:ring-2 focus-within:ring-ring",
                      fieldErrors.slug ? "border-danger" : "border-line",
                    )}
                  >
                    <span className="shrink-0 font-mono text-sm text-ink-faint">
                      /sites/
                    </span>
                    <input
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
                      aria-invalid={Boolean(fieldErrors.slug)}
                      className="w-full min-w-0 bg-transparent font-mono text-sm text-ink outline-none placeholder:text-ink-faint"
                    />
                  </div>
                  {fieldErrors.slug ? (
                    <p
                      role="alert"
                      className="flex items-start gap-1.5 text-xs font-medium text-danger"
                    >
                      <AlertCircle
                        className="mt-0.5 size-3.5 shrink-0"
                        aria-hidden="true"
                      />
                      <span>{fieldErrors.slug}</span>
                    </p>
                  ) : (
                    <p className="text-xs text-ink-faint">
                      Auto-derived from project name. Reserved paths like admin or api are
                      blocked.
                    </p>
                  )}
                </div>

                <Field
                  label="Description"
                  htmlFor="create-description"
                  hint="Optional — shown in lists and search."
                >
                  <Textarea
                    id="create-description"
                    value={form.description}
                    onChange={(event) => update({ description: event.target.value })}
                    placeholder="e.g. Marketing site"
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
                    className="h-11"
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
                              "relative rounded-xl border bg-surface p-4 text-left transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                              selected
                                ? "border-ink bg-bg-subtle"
                                : "border-line hover:border-line-strong",
                            )}
                          >
                            {selected && (
                              <span
                                className="absolute right-3 top-3 flex size-5 items-center justify-center rounded-full bg-ink text-white dark:bg-lime dark:text-on-lime"
                                aria-hidden="true"
                              >
                                <Check className="size-3" />
                              </span>
                            )}
                            <span
                              className={cn(
                                "flex size-9 items-center justify-center rounded-lg border border-line",
                                selected
                                  ? "bg-surface text-accent"
                                  : "bg-bg-subtle text-ink-muted",
                              )}
                            >
                              <Icon className="size-4.5" aria-hidden="true" />
                            </span>
                            <span className="mt-3 block text-sm font-semibold text-ink">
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
                  hint="Relative path to the root HTML document served at /. Default index.html."
                  error={fieldErrors.entryPoint}
                  required
                >
                  <Input
                    id="create-entry"
                    value={form.entryPoint}
                    onChange={(event) => update({ entryPoint: event.target.value })}
                    className="h-11 font-mono"
                    aria-invalid={Boolean(fieldErrors.entryPoint)}
                  />
                </Field>

                <div>
                  <p className="text-sm font-medium text-ink">Hosting features</p>
                  <div className="mt-1 divide-y divide-line border-y border-line">
                    <SwitchRow
                      label="SPA fallback"
                      hint="Serve the entry point on 404s for client-side routing."
                      checked={form.spaFallback}
                      onCheckedChange={(value) => update({ spaFallback: value })}
                    />
                    <SwitchRow
                      label="Directory index"
                      hint="Automatically resolve folder paths to index.html."
                      checked={form.directoryIndex}
                      onCheckedChange={(value) => update({ directoryIndex: value })}
                    />
                    <SwitchRow
                      label="Compression"
                      hint="Serve Brotli and Gzip compressed assets at edge POPs."
                      checked={form.compression}
                      onCheckedChange={(value) => update({ compression: value })}
                    />
                  </div>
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
                    className="h-11"
                  >
                    {(Object.keys(CACHE_PRESET_LABELS) as CachePreset[]).map((preset) => (
                      <option key={preset} value={preset}>
                        {CACHE_PRESET_LABELS[preset]}
                      </option>
                    ))}
                  </NativeSelect>
                </Field>
              </div>
            )}

            {step === "review" && (
              <div className="space-y-4 animate-fade-in" key="review">
                <dl className="divide-y divide-line overflow-hidden rounded-xl border border-line">
                  {reviewRow("Name", form.name)}
                  {reviewRow(
                    "Live path",
                    <span className="font-mono text-accent-strong">
                      /sites/{form.slug.trim()}/
                    </span>,
                  )}
                  {reviewRow(
                    "Visibility",
                    <Badge tone={VISIBILITY_META[form.visibility].tone} dot>
                      {VISIBILITY_META[form.visibility].label}
                    </Badge>,
                  )}
                  {reviewRow(
                    "Framework",
                    <span className="font-mono text-[13px]">
                      {form.framework.trim() || "—"}
                    </span>,
                  )}
                  {reviewRow(
                    "Entry point",
                    <span className="font-mono text-[13px]">
                      {form.entryPoint.trim()}
                    </span>,
                  )}
                  {reviewRow(
                    "Cache preset",
                    form.cachePreset.charAt(0).toUpperCase() + form.cachePreset.slice(1),
                  )}
                  {reviewRow(
                    "Hosting features",
                    enabledFeatures.length > 0 ? enabledFeatures.join(", ") : "None",
                  )}
                  {form.description.trim() &&
                    reviewRow("Description", form.description.trim())}
                </dl>

                <div className="flex items-center gap-2.5 rounded-lg border border-line bg-bg-subtle px-4 py-3">
                  <ShieldCheck
                    className="size-4 shrink-0 text-accent"
                    aria-hidden="true"
                  />
                  <span className="flex-1 text-xs text-ink-muted">
                    Idempotency key protects against duplicate submission
                  </span>
                  <span className="font-mono text-xs text-ink-faint">
                    {idempotencyKeyRef.current.slice(0, 16)}…
                  </span>
                </div>

                {form.visibility !== "public" && (
                  <p className="rounded-lg border border-line bg-surface-2 px-4 py-3 text-xs leading-relaxed text-ink-muted">
                    Visibility is applied right after creation and can be changed later in
                    project settings (workspace → Settings → Visibility).
                  </p>
                )}
              </div>
            )}
          </div>

          <footer className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-line px-6 py-4">
            <Button
              type="button"
              variant="outline"
              disabled={stepIndex === 0 || submitting}
              onClick={() => setStepIndex((value) => Math.max(0, value - 1))}
            >
              <ArrowLeft aria-hidden="true" /> Back
            </Button>
            {step !== "review" ? (
              <Button
                type="button"
                size="lg"
                className="h-11"
                onClick={(event) => {
                  // Prevent form activation: this button re-renders into the
                  // type="submit" Create button on the review step, and the
                  // browser would otherwise submit on the same click.
                  event.preventDefault();
                  nextStep();
                }}
              >
                Continue <ArrowRight aria-hidden="true" />
              </Button>
            ) : (
              <Button type="submit" loading={submitting} size="lg" className="h-11">
                Create project
              </Button>
            )}
          </footer>
        </section>

        <aside className="flex flex-col rounded-xl border border-line bg-surface p-5 lg:sticky lg:top-5 lg:col-span-4">
          <div className="flex items-start justify-between gap-2">
            <div>
              <h2 className="font-display text-[15px] font-bold text-ink">
                Live preview
              </h2>
              <p className="mt-0.5 text-sm text-ink-muted">Edge provisioning summary</p>
            </div>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-line bg-bg-subtle px-2.5 py-1 text-xs font-medium text-accent-strong">
              <span className="size-1.5 rounded-full bg-lime" aria-hidden="true" />
              {step === "review" ? "Ready" : "Draft"}
            </span>
          </div>

          <div className="mt-4 rounded-lg border border-line bg-bg-subtle p-3.5">
            <span className="text-xs text-ink-muted">Target endpoint</span>
            <p className="mt-1 break-all font-mono text-sm text-ink">
              /sites/{slug || "…"}/
            </p>
          </div>

          <div className="mt-2">
            {railRow("Visibility", VISIBILITY_META[form.visibility].label)}
            {railRow("Framework", form.framework.trim() || "—", true)}
            {railRow(
              "Cache preset",
              form.cachePreset.charAt(0).toUpperCase() + form.cachePreset.slice(1),
            )}
          </div>
        </aside>
      </form>
    </div>
  );
}
