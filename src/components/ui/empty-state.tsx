import type { ReactNode } from "react";

import { BrandImage, type BrandImageName } from "@/components/ui/brand-image";
import { cn } from "@/lib/utils/cn";

/**
 * Empty state on the flowing surface: optional brand still, one clear
 * sentence about what happened, one next action. No dashed box, no blame.
 */
export function EmptyState({
  title,
  description,
  action,
  image,
  className,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
  image?: BrandImageName;
  className?: string;
}) {
  return (
    <div className={cn("flex min-w-0 flex-col items-start gap-5 py-6 sm:flex-row sm:items-center", className)}>
      {image ? (
        <BrandImage name={image} className="aspect-[4/3] w-full max-w-[220px] sm:w-44" />
      ) : null}
      <div className="min-w-0">
        <h3 className="font-display text-lg font-extrabold leading-7">{title}</h3>
        {description ? (
          <p className="mt-2 max-w-md text-sm leading-7 text-muted-foreground">{description}</p>
        ) : null}
        {action ? <div className="mt-4">{action}</div> : null}
      </div>
    </div>
  );
}
