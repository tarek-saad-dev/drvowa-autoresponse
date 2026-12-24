import type { ButtonHTMLAttributes, ReactNode } from "react";

import { cn } from "@/lib/utils/cn";

type ButtonVariant = "primary" | "default" | "secondary" | "ghost" | "danger" | "outline";
type ButtonSize = "sm" | "md" | "lg";

export type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  children: ReactNode;
};

/**
 * Cinematic variants on semantic tokens: one neon primary action with a
 * restrained glow, glass for secondary/outline over charcoal scenes.
 */
const variantClass: Record<ButtonVariant, string> = {
  primary:
    "bg-primary text-primary-foreground shadow-[0_0_22px_color-mix(in_srgb,var(--primary)_32%,transparent)] hover:bg-primary-hover",
  default:
    "bg-primary text-primary-foreground shadow-[0_0_22px_color-mix(in_srgb,var(--primary)_32%,transparent)] hover:bg-primary-hover",
  secondary: "drvo-glass text-foreground hover:border-primary/35",
  ghost: "bg-transparent text-foreground hover:bg-secondary",
  danger: "bg-destructive text-destructive-foreground hover:opacity-90",
  outline: "drvo-glass text-foreground hover:border-primary/40 hover:text-primary",
};

const sizeClass: Record<ButtonSize, string> = {
  sm: "min-h-9 px-3 text-sm",
  md: "min-h-11 px-4 text-sm",
  lg: "min-h-12 px-6 text-base",
};

export function Button({
  className,
  variant = "primary",
  size = "md",
  type = "button",
  disabled,
  loading = false,
  children,
  ...props
}: ButtonProps) {
  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={cn(
        "inline-flex min-w-0 items-center justify-center gap-2 rounded-full py-2 font-extrabold active:scale-[0.98] motion-reduce:active:scale-100",
        "transition-[color,background-color,border-color,box-shadow] duration-150",
        "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring",
        "disabled:cursor-not-allowed disabled:border-border disabled:bg-surface disabled:text-muted-foreground disabled:shadow-none",
        "motion-reduce:transition-none",
        variantClass[variant],
        sizeClass[size],
        className,
      )}
      {...props}
    >
      {loading ? (
        <span
          aria-hidden="true"
          className="h-4 w-4 shrink-0 animate-spin rounded-full border-2 border-current border-e-transparent motion-reduce:animate-none"
        />
      ) : null}
      {children}
    </button>
  );
}
