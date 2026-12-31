import { Check, RefreshCw, Shield, ShieldCheck, TrendingUp } from "lucide-react";
import type { ReactNode } from "react";
import { Brand } from "../../components/brand.js";
import { cn } from "../../lib/utils.js";

/**
 * Split auth layout ported from the prototype design: white form panel
 * (left, 6/12) + showcase panel (right, 6/12) with dot-grid canvas.
 * The showcase differs per surface (`panel`): login shows the telemetry
 * bento; change-password shows the credential-requirements checklist.
 * Prototype-only chrome (state-switcher footer, route pills) is not ported.
 */
export function AuthLayout({
  children,
  panel = "login",
}: {
  children: ReactNode;
  panel?: "login" | "change-password";
}) {
  return (
    <div className="grid min-h-dvh lg:grid-cols-12">
      <main className="flex flex-col justify-between border-b border-line bg-surface p-5 sm:p-6 lg:col-span-6 lg:border-b-0 lg:border-r lg:px-14 lg:py-10">
        <header className="flex items-center justify-between gap-3">
          <span className="lg:hidden">
            <Brand />
          </span>
          <span className="hidden lg:block" aria-hidden="true" />
        </header>

        <section
          className="mx-auto my-10 flex w-full max-w-[400px] flex-col gap-5 animate-slide-up"
          aria-label={panel === "login" ? "Sign in" : "Change password"}
        >
          {children}
        </section>

        <span aria-hidden="true" />
      </main>

      <aside
        className="hidden bg-bg lg:col-span-6 lg:flex lg:flex-col lg:justify-center lg:p-14"
        aria-hidden="true"
        style={{
          backgroundImage:
            "radial-gradient(circle, rgba(20,22,25,0.13) 1px, transparent 1px)",
          backgroundSize: "20px 20px",
        }}
      >
        <div className="mx-auto flex w-full max-w-[500px] flex-col gap-5">
          {panel === "login" ? <LoginShowcase /> : <ChangePasswordShowcase />}
        </div>
      </aside>
    </div>
  );
}

function StatusPill({ dotClass, children }: { dotClass: string; children: ReactNode }) {
  return (
    <span className="inline-flex items-center gap-2 rounded-full border border-line bg-surface px-3 py-1.5">
      <span className={cn("size-2 rounded-full", dotClass)} />
      <span className="text-xs font-medium text-ink">{children}</span>
    </span>
  );
}

const WEEK_BARS = [
  { day: "Mon", height: "h-10" },
  { day: "Tue", height: "h-12" },
  { day: "Wed", height: "h-16", lime: true },
  { day: "Thu", height: "h-11" },
  { day: "Fri", height: "h-14" },
  { day: "Sat", height: "h-9" },
  { day: "Sun", height: "h-12" },
];

function LoginShowcase() {
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <Brand />
        <StatusPill dotClass="bg-lime">All 48 edge nodes healthy</StatusPill>
      </div>

      <article className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-[16px] font-bold text-ink">
              Console telemetry
            </h2>
            <p className="mt-0.5 text-sm text-ink-muted">
              Global control plane · Last 7 days
            </p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-[6px] border border-line bg-bg-subtle px-2.5 py-1 text-xs font-medium tabular-nums text-accent">
            <TrendingUp className="size-3.5" aria-hidden="true" />
            99.98%
          </span>
        </header>

        <div className="grid grid-cols-3 gap-3">
          {[
            { label: "P95 latency", value: "14ms" },
            { label: "Deployments", value: "1,284" },
            { label: "Cache hit", value: "97.4%" },
          ].map((stat) => (
            <div
              key={stat.label}
              className="flex flex-col gap-1 rounded-lg bg-bg-subtle p-3"
            >
              <span className="text-sm text-ink-muted">{stat.label}</span>
              <span className="font-display text-[18px] font-bold tabular-nums text-ink">
                {stat.value}
              </span>
            </div>
          ))}
        </div>

        <div
          className="flex h-24 items-end justify-between gap-2 border-t border-line pt-2"
          aria-hidden="true"
        >
          {WEEK_BARS.map((bar) => (
            <div key={bar.day} className="flex flex-1 flex-col items-center gap-1.5">
              <div
                className={cn(
                  "w-full rounded-[6px]",
                  bar.height,
                  bar.lime ? "bg-lime" : "bg-surface-2",
                )}
              />
              <span
                className={cn(
                  "text-xs",
                  bar.lime ? "font-medium text-ink" : "text-ink-muted",
                )}
              >
                {bar.day}
              </span>
            </div>
          ))}
        </div>
      </article>

      <article className="flex flex-col gap-3 rounded-xl bg-lime [background-image:var(--lime-card)] p-5 text-on-lime">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">Zero-trust operator access</span>
          <ShieldCheck className="size-5" aria-hidden="true" />
        </div>
        <p className="text-balance font-display text-[16px] font-bold leading-snug">
          Adaptive lockout protection and hardware-backed audit logs enabled.
        </p>
        <div className="flex items-center justify-between pt-1">
          <span className="font-mono text-xs">SOC 2 Type II · TLS 1.3</span>
          <span className="text-xs font-medium">StaticCloud v2.4</span>
        </div>
      </article>
    </>
  );
}

const POLICY_ITEMS = [
  { text: "At least 12 characters long", meta: "12+" },
  { text: "Unique from last 5 passwords", meta: "History" },
  { text: "Mix of letters, numbers, or symbols", meta: "Entropy" },
];

function ChangePasswordShowcase() {
  return (
    <>
      <div className="flex items-center justify-between gap-3">
        <Brand />
        <StatusPill dotClass="bg-warning">90-day rotation policy</StatusPill>
      </div>

      <article className="flex flex-col gap-4 rounded-xl border border-line bg-surface p-5">
        <header className="flex items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-[16px] font-bold text-ink">
              Credential requirements
            </h2>
            <p className="mt-0.5 text-sm text-ink-muted">
              Applied to first-login &amp; scheduled rotations
            </p>
          </div>
          <span className="inline-flex items-center gap-1 rounded-[6px] border border-line bg-bg-subtle px-2.5 py-1 text-xs font-medium text-accent">
            <Shield className="size-3.5" aria-hidden="true" />
            Enforced
          </span>
        </header>

        <ul className="flex flex-col gap-3">
          {POLICY_ITEMS.map((item) => (
            <li
              key={item.text}
              className="flex items-center justify-between gap-3 rounded-lg bg-bg-subtle p-3"
            >
              <span className="flex items-center gap-3">
                <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-lime text-on-lime">
                  <Check className="size-4" aria-hidden="true" />
                </span>
                <span className="text-sm text-ink">{item.text}</span>
              </span>
              <span className="font-mono text-xs text-ink-muted">{item.meta}</span>
            </li>
          ))}
        </ul>
      </article>

      <article className="flex flex-col gap-3 rounded-xl bg-lime [background-image:var(--lime-card)] p-5 text-on-lime">
        <div className="flex items-center justify-between gap-2">
          <span className="text-sm font-medium">Seamless session handoff</span>
          <RefreshCw className="size-5" aria-hidden="true" />
        </div>
        <p className="text-balance font-display text-[16px] font-bold leading-snug">
          Active operator tokens rotate automatically once your new password is saved.
        </p>
        <div className="flex items-center justify-between pt-1">
          <span className="font-mono text-xs">Account §7 · Shared Form</span>
          <span className="text-xs font-medium">StaticCloud v2.4</span>
        </div>
      </article>
    </>
  );
}
