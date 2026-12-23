"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

import { Button } from "@/components/ui/button";

export type ConfirmOptions = {
  title?: string;
  message: string;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: "default" | "destructive";
};

type ActiveConfirm = ConfirmOptions & {
  resolve: (confirmed: boolean) => void;
};

/**
 * Declarative + imperative Apple-style AlertDialog replacing browser `window.confirm`.
 * Dimming scrim focuses attention; Escape or backdrop click safely cancels.
 */
export function ConfirmDialog({
  open,
  title,
  message,
  confirmLabel = "تأكيد",
  cancelLabel = "إلغاء",
  tone = "default",
  onConfirm,
  onCancel,
}: ConfirmOptions & {
  open: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const dialogRef = useRef<HTMLElement | null>(null);

  useEffect(() => {
    if (!open) return;
    const prev = document.activeElement as HTMLElement | null;
    dialogRef.current?.querySelector<HTMLButtonElement>("button")?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onCancel();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      prev?.focus?.();
    };
  }, [open, onCancel]);

  if (!open || typeof document === "undefined") return null;

  return createPortal(
    <div
      dir="rtl"
      className="ui-backdrop-enter fixed inset-0 z-[90] flex items-end justify-center bg-black/60 p-4 backdrop-blur-sm sm:items-center"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <section
        ref={dialogRef}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="drvo-confirm-title"
        aria-describedby="drvo-confirm-desc"
        className="ui-modal-enter drvo-chrome-sheet relative isolate w-full max-w-md overflow-hidden rounded-2xl border border-border p-5 shadow-md sm:p-6"
      >
        <div aria-hidden="true" className="drvo-drafting-grid opacity-55" />
        <div className="relative z-10 space-y-4">
          <div className="space-y-2">
            <h2 id="drvo-confirm-title" className="text-base font-extrabold text-foreground">
              {title || (tone === "destructive" ? "تأكيد الإجراء" : "تأكيد المتابعة")}
            </h2>
            <p
              id="drvo-confirm-desc"
              className="whitespace-pre-line text-sm leading-7 text-muted-foreground"
            >
              {message}
            </p>
          </div>
          <div className="flex flex-wrap justify-end gap-2 pt-1">
            <Button
              type="button"
              variant="outline"
              onClick={onCancel}
            >
              {cancelLabel}
            </Button>
            <Button
              type="button"
              variant={tone === "destructive" ? "danger" : "primary"}
              onClick={onConfirm}
            >
              {confirmLabel}
            </Button>
          </div>
        </div>
      </section>
    </div>,
    document.body
  );
}

/**
 * Drop-in async replacement for `window.confirm(...)`.
 * Returns `{ confirm, dialog }` — render `{dialog}` once inside your component.
 */
export function useConfirmDialog() {
  const [active, setActive] = useState<ActiveConfirm | null>(null);

  const confirm = useCallback((input: string | ConfirmOptions): Promise<boolean> => {
    const opts: ConfirmOptions = typeof input === "string" ? { message: input } : input;
    return new Promise<boolean>((resolve) => {
      setActive({ ...opts, resolve });
    });
  }, []);

  const handleClose = useCallback((result: boolean) => {
    setActive((current) => {
      current?.resolve(result);
      return null;
    });
  }, []);

  const dialog = active ? (
    <ConfirmDialog
      open
      title={active.title}
      message={active.message}
      confirmLabel={active.confirmLabel}
      cancelLabel={active.cancelLabel}
      tone={active.tone}
      onConfirm={() => handleClose(true)}
      onCancel={() => handleClose(false)}
    />
  ) : null;

  return { confirm, dialog };
}
