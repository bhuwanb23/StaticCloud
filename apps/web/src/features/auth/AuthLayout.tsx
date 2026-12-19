import { Activity, History, Rocket, ShieldCheck } from "lucide-react";
import type { ReactNode } from "react";
import { Brand } from "../../components/brand.js";
import { useTheme } from "../../app/theme.js";
import { Moon, Sun } from "lucide-react";
import { cn } from "../../lib/utils.js";

const HIGHLIGHTS = [
  {
    icon: Rocket,
    title: "Deploy in seconds",
    text: "Drop a ZIP — validation, extraction and publishing run as one guided pipeline.",
  },
  {
    icon: History,
    title: "Instant rollbacks",
    text: "Every release stays addressable, so going back is a single confirmation.",
  },
  {
    icon: ShieldCheck,
    title: "Roles & audit trail",
    text: "Owner, developer and viewer access with a full activity record.",
  },
  {
    icon: Activity,
    title: "Platform health",
    text: "Overload, admission and rate-limit signals surfaced for operators.",
  },
];

/**
 * Split auth layout (Phase 7.3): brand panel on large screens, focused
 * form column beside it. No fabricated metrics — every claim maps to a
 * real console capability.
 */
export function AuthLayout({ children }: { children: ReactNode }) {
  const { theme, toggleTheme } = useTheme();

  return (
    <div className="grid min-h-dvh lg:grid-cols-[1.05fr_1fr]">
      <aside
        className="relative hidden overflow-hidden lg:flex lg:flex-col"
        aria-hidden="true"
      >
        <div className="absolute inset-0 bg-[var(--gradient-brand)] opacity-90" />
        <div
          className="absolute inset-0"
          style={{
            backgroundImage:
              "radial-gradient(40rem 26rem at 15% 8%, rgba(255,255,255,0.22), transparent 60%), radial-gradient(36rem 24rem at 85% 90%, rgba(0,0,0,0.28), transparent 60%)",
          }}
        />
        <div className="relative flex flex-1 flex-col justify-between p-10 xl:p-14">
          <Brand />
          <div className="max-w-md text-white">
            <h2 className="text-4xl font-semibold leading-tight tracking-tight xl:text-[2.75rem]">
              Static sites, calmly operated.
            </h2>
            <p className="mt-4 text-base leading-relaxed text-white/80">
              Projects, deployments, releases and the people behind them — one fast
              console for your self-hosted sites.
            </p>
            <ul className="mt-10 space-y-5">
              {HIGHLIGHTS.map((item) => (
                <li key={item.title} className="flex gap-3.5">
                  <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-white/15 backdrop-blur">
                    <item.icon className="size-[18px]" />
                  </span>
                  <span>
                    <span className="block text-sm font-semibold">{item.title}</span>
                    <span className="mt-0.5 block text-sm leading-relaxed text-white/75">
                      {item.text}
                    </span>
                  </span>
                </li>
              ))}
            </ul>
          </div>
          <p className="text-sm text-white/60">
            StaticCloud · Self-hosted static hosting
          </p>
        </div>
      </aside>

      <div className="relative flex flex-col">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 top-0 h-64"
          style={{
            backgroundImage:
              "radial-gradient(36rem 14rem at 50% -6rem, color-mix(in srgb, var(--accent) 16%, transparent), transparent 70%)",
          }}
        />
        <header className="relative flex items-center justify-between px-5 py-4 sm:px-8">
          <span className="lg:hidden">
            <Brand />
          </span>
          <span className="hidden lg:block" aria-hidden="true" />
          <button
            type="button"
            onClick={toggleTheme}
            aria-label={
              theme === "dark" ? "Switch to light theme" : "Switch to dark theme"
            }
            className={cn(
              "inline-flex size-9 items-center justify-center rounded-md border border-line bg-surface-2 text-ink-muted transition-colors hover:text-ink",
              "focus-visible:ring-2 focus-visible:ring-ring outline-none",
            )}
          >
            {theme === "dark" ? (
              <Sun className="size-[18px]" aria-hidden="true" />
            ) : (
              <Moon className="size-[18px]" aria-hidden="true" />
            )}
          </button>
        </header>
        <main className="relative flex flex-1 items-center justify-center px-5 pb-16 pt-4 sm:px-8">
          <div className="w-full max-w-[26rem] animate-slide-up">{children}</div>
        </main>
      </div>
    </div>
  );
}
