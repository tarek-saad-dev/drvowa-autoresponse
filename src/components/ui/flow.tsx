import type { ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

/**
 * Flow primitives for the client redesign: one hero per screen, then quiet
 * sections separated by hairlines on a single surface — not a grid of
 * identical cards. Every screen keeps exactly one primary action; these
 * components only carry hierarchy, never data or behavior.
 */

export function PageIntro({
  eyebrow,
  title,
  description,
  action,
  className,
}: {
  eyebrow?: string;
  title: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  className?: string;
}) {
  return (
    <header className={cn("flex min-w-0 flex-wrap items-end justify-between gap-x-6 gap-y-4", className)}>
      <div className="min-w-0 max-w-2xl">
        {eyebrow ? <p className="drvo-eyebrow">{eyebrow}</p> : null}
        <h1 className={cn("drvo-hero-title", eyebrow && "mt-2")}>{title}</h1>
        {description ? (
          <p className="mt-3 text-sm leading-7 text-muted-foreground sm:text-[15px]">{description}</p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </header>
  );
}

export function FlowSection({
  title,
  description,
  action,
  children,
  className,
  labelledBy,
}: {
  title?: ReactNode;
  description?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
  className?: string;
  labelledBy?: string;
}) {
  return (
    <section aria-labelledby={labelledBy} className={cn("drvo-flow-section min-w-0", className)}>
      {title || action ? (
        <div className="mb-5 flex min-w-0 flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            {title ? <h2 id={labelledBy} className="drvo-section-title">{title}</h2> : null}
            {description ? (
              <p className="mt-1.5 max-w-xl text-[13px] leading-6 text-muted-foreground">{description}</p>
            ) : null}
          </div>
          {action ? <div className="shrink-0">{action}</div> : null}
        </div>
      ) : null}
      {children}
    </section>
  );
}

/** Quiet inline stat: big number, small label — used in a divided row, not cards. */
export function FlowStat({
  label,
  value,
  hint,
  attention = false,
  className,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  attention?: boolean;
  className?: string;
}) {
  return (
    <div className={cn("min-w-0 px-4 py-1 first:ps-0 sm:px-6", className)}>
      <p className="text-xs font-bold leading-5 text-muted-foreground">{label}</p>
      <p className={cn("drvo-stat-value mt-1.5", attention && "text-warning")}>{value}</p>
      {hint ? <p className="mt-1.5 text-[11px] leading-5 text-muted-foreground">{hint}</p> : null}
    </div>
  );
}
