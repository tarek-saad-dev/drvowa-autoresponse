import Link from "next/link";

import { AppIcon } from "@/components/ui/app-icon";

/**
 * Whoever waits on the owner: one amber glass strip, one big number,
 * one action — the reference's «عميل مستني ردك / رد عليه».
 */
export function HumanInterventionBanner({
  count,
}: {
  count: number;
}) {
  if (count <= 0) return null;

  const title =
    count === 1
      ? "عميل مستني ردك"
      : "عملاء مستنيين ردك";

  return (
    <section aria-label="تدخل بشري مطلوب" className="drvo-waiting-strip px-5 py-5 sm:px-6">
      <div className="flex flex-wrap items-center gap-x-5 gap-y-4">
        <p className="drvo-big-number text-warning" aria-hidden="true">
          {count.toLocaleString("en-US")}
        </p>
        <div className="min-w-0 flex-1">
          <h2 className="text-lg font-black sm:text-xl">
            {count === 1 ? title : `${count.toLocaleString("en-US")} ${title}`}
          </h2>
          <p className="mt-1 text-sm leading-6 text-muted-foreground">
            الموظف حوّل المحادثة ليك عشان تكمل معاه
          </p>
        </div>
        <Link
          href="/dashboard/inbox?filter=FOLLOW_UP"
          className="inline-flex min-h-12 shrink-0 items-center gap-1.5 rounded-full bg-[#ffc25e] px-6 py-3 text-sm font-black text-[#241a05] transition hover:brightness-105 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
        >
          رد عليهم
          <AppIcon name="arrow-left" className="h-4 w-4" />
        </Link>
      </div>
    </section>
  );
}
