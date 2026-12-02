"use client";

import { useEffect, useRef, type ReactNode } from "react";
import { Button } from "./Button";
import { InlineError } from "./States";

/**
 * A modal built on the native <dialog> element, which provides the focus
 * trap, Escape-to-close and the inert background without any extra code.
 */
export function Dialog({
  open,
  onClose,
  title,
  children,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (dialog === null) {
      return;
    }
    if (open && !dialog.open) {
      dialog.showModal();
    } else if (!open && dialog.open) {
      dialog.close();
    }
  }, [open]);

  return (
    <dialog
      ref={ref}
      onClose={onClose}
      // A click that lands on the <dialog> itself is a click on the backdrop.
      onClick={(event) => {
        if (event.target === ref.current) onClose();
      }}
      className="m-auto w-[calc(100%-2rem)] max-w-md rounded-xl bg-background p-0 text-foreground shadow-xl backdrop:bg-black/50"
    >
      {open && (
        <div className="space-y-4 p-5">
          <h3 className="text-lg font-semibold">{title}</h3>
          {children}
        </div>
      )}
    </dialog>
  );
}

/**
 * Asks before a destructive or irreversible action. The dialog stays open
 * while the action runs and shows the server's reason if it is refused.
 */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel,
  pendingLabel,
  pending,
  error,
  onConfirm,
  onCancel,
  cancelLabel = "Keep it",
  confirmVariant = "danger",
}: {
  open: boolean;
  title: string;
  children: ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  /** Defaults suit deleting things; override for other irreversible steps. */
  cancelLabel?: string;
  confirmVariant?: "danger" | "primary";
  pending: boolean;
  error: string | null;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog open={open} onClose={onCancel} title={title}>
      <div className="text-sm text-zinc-600 dark:text-zinc-400">{children}</div>
      <InlineError message={error} />
      <div className="flex flex-wrap justify-end gap-3">
        <Button onClick={onCancel} disabled={pending}>
          {cancelLabel}
        </Button>
        <Button
          variant={confirmVariant}
          onClick={onConfirm}
          pending={pending}
          pendingLabel={pendingLabel}
        >
          {confirmLabel}
        </Button>
      </div>
    </Dialog>
  );
}
