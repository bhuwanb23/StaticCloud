import { useEffect, useState, type ReactNode } from "react";
import { Input } from "./input.js";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./dialog.js";
import { Button } from "./button.js";
import { Field } from "./field.js";

export type ConfirmDialogProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  /** When set, the user must type this exact value to enable confirm. */
  typedConfirmation?: string;
  typedConfirmationLabel?: string;
  variant?: "primary" | "danger";
  loading?: boolean;
  onConfirm: () => void;
};

/**
 * Confirmation dialog (Phase 7.1). Supports typed-confirmation for
 * destructive actions (e.g. typing a project slug to delete it) and a
 * loading state on the confirm button.
 */
export function ConfirmDialog({
  open,
  onOpenChange,
  title,
  description,
  confirmLabel,
  typedConfirmation,
  typedConfirmationLabel,
  variant = "danger",
  loading = false,
  onConfirm,
}: ConfirmDialogProps) {
  const [typed, setTyped] = useState("");

  useEffect(() => {
    if (open) setTyped("");
  }, [open]);

  const needsTyped = typedConfirmation !== undefined;
  const canConfirm = !needsTyped || typed === typedConfirmation;

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription asChild>
            <div className="space-y-2 text-sm text-ink-muted">{description}</div>
          </DialogDescription>
        </DialogHeader>
        {needsTyped && (
          <Field
            label={typedConfirmationLabel ?? `Type ${typedConfirmation} to confirm`}
            htmlFor="confirm-typed-value"
          >
            <Input
              id="confirm-typed-value"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
              placeholder={typedConfirmation}
              autoComplete="off"
              aria-invalid={typed.length > 0 && !canConfirm}
            />
          </Field>
        )}
        <DialogFooter>
          <Button
            type="button"
            variant="secondary"
            onClick={() => onOpenChange(false)}
            disabled={loading}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={variant}
            loading={loading}
            disabled={!canConfirm}
            onClick={() => {
              onConfirm();
              if (!needsTyped) onOpenChange(false);
            }}
          >
            {confirmLabel}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
