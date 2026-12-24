import Link from "next/link";

import { Button } from "@/components/ui/button";
import type { ReceptionistStatus } from "@/lib/dashboard/receptionist-status";
import { cn } from "@/lib/utils/cn";

const toneStyles: Record<ReceptionistStatus["tone"], string> = {
  success: "border-success/35",
  warning: "border-warning/45",
  danger: "border-destructive/45",
  neutral: "",
};

const dotStyles: Record<ReceptionistStatus["tone"], string> = {
  success: "bg-success shadow-[0_0_12px_var(--success)]",
  warning: "bg-warning shadow-[0_0_12px_var(--warning)]",
  danger: "bg-destructive shadow-[0_0_12px_var(--destructive)]",
  neutral: "bg-muted-foreground",
};

export function ReceptionistStatusCard({
  status,
}: {
  status: ReceptionistStatus;
}) {
  return (
    <section
      aria-live="polite"
      className={cn(
        "drvo-glass rounded-[1.375rem] px-5 py-5 sm:px-6",
        toneStyles[status.tone],
      )}
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span
              className={cn(
                "h-2.5 w-2.5 shrink-0 rounded-full",
                dotStyles[status.tone],
                status.kind === "working" && "motion-safe:animate-pulse",
              )}
              aria-hidden
            />
            <h1 className="font-display text-2xl font-extrabold leading-snug sm:text-3xl">
              {status.headline}
            </h1>
          </div>
          <p className="mt-1.5 text-sm leading-7 text-muted-foreground">
            {status.detail}
          </p>
          <p className="mt-2 text-xs font-bold text-foreground/70">
            {status.whatsappLine}
          </p>
        </div>

        {status.action ? (
          <Link href={status.action.href} className="shrink-0">
            <Button size="sm">{status.action.label}</Button>
          </Link>
        ) : null}
      </div>
    </section>
  );
}
