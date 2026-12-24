import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

type BadgeVariant = "default" | "success" | "warning" | "info" | "muted";

const variantClass: Record<BadgeVariant, string> = {
  default: "drvo-glass text-foreground",
  success: "border border-success/35 bg-success-soft/70 text-success",
  warning: "border border-warning/40 bg-warning-soft/70 text-warning",
  info: "border border-info/35 bg-info-soft/70 text-info",
  muted: "drvo-glass text-muted-foreground",
};

export type BadgeProps = HTMLAttributes<HTMLSpanElement> & {
  variant?: BadgeVariant;
  children: ReactNode;
};

export function Badge({
  className,
  variant = "default",
  children,
  ...props
}: BadgeProps) {
  return (
    <span
      className={cn(
        "inline-flex max-w-full items-center gap-1.5 rounded-full px-2.5 py-1 text-[11px] font-bold leading-tight",
        variantClass[variant],
        className,
      )}
      {...props}
    >
      {children}
    </span>
  );
}
