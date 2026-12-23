import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

export function EmptyState({
  title,
  description,
  action,
  className,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <div
      className={cn(
        "relative isolate flex min-w-0 flex-col items-start gap-3 overflow-hidden rounded-2xl border border-dashed border-border bg-surface/40 px-5 py-8",
        className,
      )}
    >
      <div aria-hidden="true" className="drvo-drafting-grid opacity-70" />
      <div className="relative z-10 flex min-w-0 flex-col items-start gap-2.5">
        <h3 className="text-base font-bold leading-6 tracking-tight">{title}</h3>
        {description ? (
          <p className="max-w-md text-sm leading-6 text-muted-foreground">
            {description}
          </p>
        ) : null}
        {action ? <div className="pt-1.5">{action}</div> : null}
      </div>
    </div>
  );
}
