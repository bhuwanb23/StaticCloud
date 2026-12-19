import {
  forwardRef,
  type InputHTMLAttributes,
  type SelectHTMLAttributes,
  type TextareaHTMLAttributes,
} from "react";
import { cn } from "../../lib/utils.js";

/**
 * Text controls (Phase 7.1). Shared chrome: surface-2 fill, hairline
 * border, accent focus ring; error state via `aria-invalid` (danger
 * border + ring) wired to Field errors.
 */
const controlBase =
  "w-full rounded-md border border-line bg-surface-2 px-3 text-sm text-ink placeholder:text-ink-faint shadow-inner transition-colors duration-150 outline-none hover:border-line-strong focus:border-accent focus:ring-2 focus:ring-ring disabled:cursor-not-allowed disabled:opacity-50 aria-invalid:border-danger aria-invalid:ring-2 aria-invalid:ring-danger/40";

export type InputProps = InputHTMLAttributes<HTMLInputElement>;

export const Input = forwardRef<HTMLInputElement, InputProps>(
  ({ className, ...props }, ref) => (
    <input ref={ref} className={cn(controlBase, "h-9", className)} {...props} />
  ),
);
Input.displayName = "Input";

export type TextareaProps = TextareaHTMLAttributes<HTMLTextAreaElement>;

export const Textarea = forwardRef<HTMLTextAreaElement, TextareaProps>(
  ({ className, ...props }, ref) => (
    <textarea
      ref={ref}
      className={cn(controlBase, "min-h-20 py-2", className)}
      {...props}
    />
  ),
);
Textarea.displayName = "Textarea";

export type SelectProps = SelectHTMLAttributes<HTMLSelectElement>;

/**
 * Styled native select — full keyboard/AT operability without portal
 * pitfalls; visually identical to the other controls.
 */
export const NativeSelect = forwardRef<HTMLSelectElement, SelectProps>(
  ({ className, children, ...props }, ref) => (
    <select
      ref={ref}
      className={cn(controlBase, "h-9 appearance-none pr-8", className)}
      {...props}
    >
      {children}
    </select>
  ),
);
NativeSelect.displayName = "NativeSelect";
