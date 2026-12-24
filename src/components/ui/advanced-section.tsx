import type { ReactNode } from "react";

/**
 * ctrl-ux gate for developer tools: collapsed by default so a business
 * owner sees one primary action, with a plain-language warning before
 * anything technical (tokens, JSON import, raw capabilities) appears.
 * Visual gate only — role/permission checks stay where they already are.
 */
export function AdvancedSection({
  title = "متقدم — أدوات المطور",
  warning = "القسم ده للمطور أو الدعم الفني. لو مش متأكد، سيبه مقفول — تغيير حاجة هنا ممكن يوقف الربط أو يستبدل بيانات.",
  children,
}: {
  title?: string;
  warning?: string;
  children: ReactNode;
}) {
  return (
    <details className="group border-t border-border/70">
      <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 py-3 text-sm font-black text-muted-foreground transition hover:text-foreground [&::-webkit-details-marker]:hidden">
        <span>{title}</span>
        <span aria-hidden className="text-xs font-bold transition group-open:rotate-180">▾</span>
      </summary>
      <div className="space-y-4 pb-2 pt-1">
        <p className="rounded-xl bg-warning-soft/40 px-3 py-2.5 text-xs leading-6 text-warning">
          {warning}
        </p>
        {children}
      </div>
    </details>
  );
}
