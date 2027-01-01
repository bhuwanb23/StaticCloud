import { AlertTriangle, CheckCircle2, Info, X } from "lucide-react";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cn } from "../../lib/utils.js";

/**
 * Toast system (Phase 7.13): stacked, typed (success/error/info),
 * auto-dismissing with pause-on-hover, announced via aria-live.
 */
export type ToastTone = "success" | "error" | "info";

export type ToastOptions = {
  title: string;
  description?: string;
  tone?: ToastTone;
  /** Milliseconds before auto-dismiss; 0 = sticky. Default 4500. */
  duration?: number;
};

type ToastItem = ToastOptions & { id: string; tone: ToastTone; closing?: boolean };

const ToastContext = createContext<{
  toast: (options: ToastOptions) => string;
  dismiss: (id: string) => void;
} | null>(null);

const toneStyles: Record<
  ToastTone,
  { icon: typeof CheckCircle2; classes: string; border: string }
> = {
  success: { icon: CheckCircle2, classes: "text-success", border: "border-lime" },
  error: { icon: AlertTriangle, classes: "text-danger", border: "border-danger" },
  info: { icon: Info, classes: "text-ink", border: "border-line" },
};

const MAX_TOASTS = 4;

function ToastCard({
  item,
  onDismiss,
}: {
  item: ToastItem;
  onDismiss: (id: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const duration = item.duration ?? 4500;
  const onDismissRef = useRef(onDismiss);
  onDismissRef.current = onDismiss;

  useEffect(() => {
    if (paused || duration <= 0) return;
    const timer = setTimeout(() => onDismissRef.current(item.id), duration);
    return () => clearTimeout(timer);
  }, [paused, duration, item.id]);

  const Icon = toneStyles[item.tone].icon;

  return (
    <div
      role={item.tone === "error" ? "alert" : "status"}
      onMouseEnter={() => setPaused(true)}
      onMouseLeave={() => setPaused(false)}
      className={cn(
        "pointer-events-auto flex w-[calc(100vw-2rem)] max-w-sm items-start gap-3 rounded-xl border bg-surface px-4 py-3 shadow-card",
        item.closing ? "animate-toast-out" : "animate-toast-in",
        toneStyles[item.tone].border,
      )}
    >
      <Icon
        className={cn("mt-0.5 size-5 shrink-0", toneStyles[item.tone].classes)}
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium text-ink">{item.title}</p>
        {item.description && (
          <p className="mt-0.5 text-sm text-ink-muted">{item.description}</p>
        )}
      </div>
      <button
        type="button"
        aria-label="Dismiss notification"
        onClick={() => onDismiss(item.id)}
        className="rounded p-0.5 text-ink-faint transition-colors hover:text-ink focus-visible:ring-2 focus-visible:ring-ring outline-none"
      >
        <X className="size-4" aria-hidden="true" />
      </button>
    </div>
  );
}

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<ToastItem[]>([]);
  const counter = useRef(0);

  // Exit choreography: mark closing (plays toast-out), then remove from
  // the store after the exit duration (instant under reduced motion).
  const dismissTimers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const dismiss = useCallback((id: string) => {
    setToasts((current) =>
      current.map((t) => (t.id === id ? { ...t, closing: true } : t)),
    );
    if (dismissTimers.current.has(id)) return;
    const reduced =
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const timer = setTimeout(
      () => {
        dismissTimers.current.delete(id);
        setToasts((current) => current.filter((t) => t.id !== id));
      },
      reduced ? 0 : 180,
    );
    dismissTimers.current.set(id, timer);
  }, []);

  useEffect(
    () => () => {
      dismissTimers.current.forEach((timer) => clearTimeout(timer));
    },
    [],
  );

  const toast = useCallback((options: ToastOptions) => {
    counter.current += 1;
    const id = `toast-${counter.current}`;
    setToasts((current) => [
      ...current.slice(-(MAX_TOASTS - 1)),
      { ...options, id, tone: options.tone ?? "info" },
    ]);
    return id;
  }, []);

  const value = useMemo(() => ({ toast, dismiss }), [toast, dismiss]);

  return (
    <ToastContext.Provider value={value}>
      {children}
      <div
        className="pointer-events-none fixed bottom-4 right-4 z-[70] flex flex-col items-end gap-2"
        aria-live="polite"
      >
        {toasts.map((item) => (
          <ToastCard key={item.id} item={item} onDismiss={dismiss} />
        ))}
      </div>
    </ToastContext.Provider>
  );
}

export function useToast() {
  const context = useContext(ToastContext);
  if (!context) throw new Error("useToast must be used within ToastProvider");
  return {
    toast: context.toast,
    dismiss: context.dismiss,
    success: (title: string, description?: string) =>
      context.toast({ title, description, tone: "success" }),
    error: (title: string, description?: string) =>
      context.toast({ title, description, tone: "error" }),
    info: (title: string, description?: string) =>
      context.toast({ title, description, tone: "info" }),
  };
}
