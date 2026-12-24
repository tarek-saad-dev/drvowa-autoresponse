import type { HTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

type AlertVariant = "info" | "success" | "warning" | "error";

const variantClass: Record<AlertVariant, string> = {
  info: "bg-info-soft/70 text-info",
  success: "bg-success-soft/70 text-success",
  warning: "bg-warning-soft/70 text-warning",
  error: "bg-destructive-soft/70 text-destructive",
};

export type AlertProps = HTMLAttributes<HTMLDivElement> & {
  variant?: AlertVariant;
  title?: string;
  children: ReactNode;
};

export function Alert({
  className,
  variant = "info",
  title,
  children,
  ...props
}: AlertProps) {
  return (
    <div
      role={variant === "warning" || variant === "error" ? "alert" : "status"}
      className={cn(
        "rounded-2xl px-4 py-3.5 text-sm leading-6",
        variantClass[variant],
        className,
      )}
      {...props}
    >
      {title ? <p className="font-semibold">{title}</p> : null}
      <div className={title ? "mt-1 opacity-90" : undefined}>{children}</div>
    </div>
  );
}
