import Link from "next/link";
import type { HomeBillingAlert } from "@/lib/dashboard/billing-alert";
import { AppIcon } from "@/components/ui/app-icon";

export function BillingHealthNotice({ alert }: { alert: HomeBillingAlert | null }) {
  if (!alert) return null;

  return (
    <section
      role="alert"
      aria-label="حالة الاشتراك وحدود الاستخدام"
      dir="rtl"
      className="drvo-waiting-strip px-5 py-5 sm:px-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div className="flex min-w-0 flex-1 items-start gap-3">
          <span aria-hidden="true" className="mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full bg-warning/15 text-warning ring-1 ring-warning/40">
            <AppIcon name="alert" className="h-4 w-4" />
          </span>
          <div className="min-w-0">
            <h2 className="text-sm font-black text-foreground sm:text-base">{alert.title}</h2>
            <p className="mt-1 text-xs leading-6 text-foreground/85 sm:text-sm">{alert.description}</p>
            {alert.detail ? <p className="mt-1 text-xs leading-6 text-muted-foreground">{alert.detail}</p> : null}
          </div>
        </div>
        <Link
          href="/dashboard/billing"
          className="inline-flex min-h-11 shrink-0 items-center justify-center gap-1.5 rounded-full bg-[#ffc25e] px-5 py-2.5 text-xs font-black text-[#241a05] transition hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2"
        >
          {alert.actionLabel}
          <AppIcon name="arrow-left" className="h-3.5 w-3.5" />
        </Link>
      </div>
    </section>
  );
}
