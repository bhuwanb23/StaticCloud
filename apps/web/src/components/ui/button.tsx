import { Slot } from "@radix-ui/react-slot";
import { cva, type VariantProps } from "class-variance-authority";
import { Loader2 } from "lucide-react";
import { forwardRef, type ButtonHTMLAttributes } from "react";
import { cn } from "../../lib/utils.js";

/**
 * Button primitive (Phase 7.1). States: default / hover / focus-visible /
 * active / disabled / loading (spinner + aria-busy). Error and success
 * outcomes are surfaced by surrounding Field errors, banners and toasts.
 */
export const buttonVariants = cva(
  "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-md text-sm font-medium transition-all duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-bg disabled:pointer-events-none disabled:opacity-50 active:translate-y-px [&_svg]:pointer-events-none [&_svg]:shrink-0",
  {
    variants: {
      variant: {
        primary: "bg-accent text-on-accent shadow-glow hover:bg-accent-strong",
        secondary:
          "border border-line bg-surface-2 text-ink hover:border-line-strong hover:bg-surface-3",
        outline:
          "border border-line bg-transparent text-ink hover:bg-accent-soft hover:text-accent-strong",
        ghost: "text-ink-muted hover:bg-surface-2 hover:text-ink",
        danger:
          "bg-danger text-white shadow-sm hover:brightness-110 dark:hover:brightness-110",
        dangerOutline:
          "border border-danger/50 bg-transparent text-danger hover:bg-danger-soft",
        success: "bg-success text-white shadow-sm hover:brightness-110",
      },
      size: {
        sm: "h-8 px-3 text-xs [&_svg]:size-3.5",
        md: "h-9 px-4 [&_svg]:size-4",
        lg: "h-10 px-5 text-[15px] [&_svg]:size-4.5",
        icon: "size-9 [&_svg]:size-4",
        iconSm: "size-7 [&_svg]:size-3.5",
      },
    },
    defaultVariants: { variant: "primary", size: "md" },
  },
);

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> &
  VariantProps<typeof buttonVariants> & {
    /** Shows a spinner, sets aria-busy and disables interaction. */
    loading?: boolean;
    /** Render the child as the button (link-styled buttons). */
    asChild?: boolean;
  };

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(
  (
    {
      className,
      variant,
      size,
      loading = false,
      asChild = false,
      disabled,
      children,
      ...props
    },
    ref,
  ) => {
    if (asChild) {
      // Slot requires exactly one element child — render it directly
      // (link-styled buttons don't show the inline spinner).
      return (
        <Slot
          ref={ref}
          className={cn(buttonVariants({ variant, size }), className)}
          aria-busy={loading || undefined}
          data-loading={loading || undefined}
          {...props}
        >
          {children}
        </Slot>
      );
    }
    return (
      <button
        ref={ref}
        className={cn(buttonVariants({ variant, size }), className)}
        disabled={disabled || loading}
        aria-busy={loading || undefined}
        data-loading={loading || undefined}
        {...props}
      >
        {loading && <Loader2 className="animate-spin" aria-hidden="true" />}
        {children}
      </button>
    );
  },
);
Button.displayName = "Button";
