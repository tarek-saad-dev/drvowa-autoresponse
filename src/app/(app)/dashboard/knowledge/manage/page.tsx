import Link from "next/link";
import { redirect } from "next/navigation";

import { KnowledgeManager } from "@/components/dashboard/knowledge-manager";
import { BrandImage } from "@/components/ui/brand-image";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { getBillingOverview } from "@/modules/billing/service";
import { listItems } from "@/modules/knowledge/service";

/** Server-side validity snapshot for the hero numbers. */
function validityCounts(items: Awaited<ReturnType<typeof listItems>>) {
  const now = Date.now();
  let expiredCount = 0;
  let expiringSoonCount = 0;
  for (const item of items) {
    if (!item.validToUtc) continue;
    const date = item.validToUtc instanceof Date ? item.validToUtc : new Date(item.validToUtc);
    if (Number.isNaN(date.getTime())) continue;
    const ms = date.getTime() - now;
    if (ms < 0) expiredCount += 1;
    else if (item.isActive && ms <= 14 * 24 * 60 * 60 * 1000) expiringSoonCount += 1;
  }
  return { expiredCount, expiringSoonCount };
}

export default async function ManageKnowledgePage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(user.userId, user.activeBusinessId);
  if (!businessId) redirect("/onboarding");

  const [items, billing] = await Promise.all([
    listItems({ businessId, includeInactive: true }),
    getBillingOverview({ businessId }),
  ]);
  const activeCount = items.filter((item) => item.isActive).length;
  const { expiredCount, expiringSoonCount } = validityCounts(items);

  return (
    <main className="mx-auto w-full max-w-[1180px] space-y-8 pb-10">
      {/* Owner teaching the employee — the knowledge scene, not a document. */}
      <header className="drvo-scene rounded-[1.75rem] shadow-[0_24px_70px_rgb(0_0_0/0.45)]">
        <BrandImage scene name="ownerTeachesEmployee" imgClassName="object-[center_32%]" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-brand-ink via-brand-ink/72 to-transparent" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-brand-ink/92 via-transparent to-brand-ink/30" />
        <div className="relative z-10 flex min-h-[300px] flex-col justify-between gap-6 px-5 py-6 sm:px-8 sm:py-8">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Link href="/dashboard/agent?tab=knowledge"
              className="inline-flex min-h-11 items-center rounded-full drvo-glass px-4 text-sm font-black text-white transition hover:bg-white/15">
              العودة لمحادثة التعليم
            </Link>
            <Link href="/dashboard/knowledge/gaps"
              className="inline-flex min-h-11 items-center rounded-full border border-brand-signal/40 bg-brand-signal/12 px-4 text-sm font-black text-brand-signal backdrop-blur-md transition hover:bg-brand-signal/20">
              فجوات المعرفة وتقرير المالك
            </Link>
          </div>
          <div className="max-w-2xl">
            <p className="drvo-eyebrow !text-brand-signal">معرفة الموظف</p>
            <h1 className="drvo-hero-headline mt-2">
              كل اللي موظفك يعرفه عن شغلك
            </h1>
            <p className="mt-2.5 max-w-xl text-sm leading-7 text-white/78 sm:text-[15px]">
              راجع المعلومات اللي اتعلمها، عدّلها، أو عطّل أي معلومة قديمة — المعلومة النشطة والسارية بس هي اللي بيستخدمها في ردوده.
            </p>
          </div>
          <dl className="flex flex-wrap items-end gap-x-10 gap-y-4">
            <div>
              <dd className="drvo-data text-5xl font-black leading-none text-brand-signal">{activeCount.toLocaleString("en-US")}</dd>
              <dt className="mt-1.5 text-xs font-bold text-white/65">معلومة نشطة بيرد بيها</dt>
            </div>
            <div>
              <dd className="drvo-data text-5xl font-black leading-none">{items.length.toLocaleString("en-US")}</dd>
              <dt className="mt-1.5 text-xs font-bold text-white/65">معلومة محفوظة كلها</dt>
            </div>
            {expiredCount > 0 ? (
              <div>
                <dd className="drvo-data text-5xl font-black leading-none text-warning">{expiredCount.toLocaleString("en-US")}</dd>
                <dt className="mt-1.5 text-xs font-bold text-white/65">انتهت صلاحيتها</dt>
              </div>
            ) : expiringSoonCount > 0 ? (
              <div>
                <dd className="drvo-data text-5xl font-black leading-none text-warning">{expiringSoonCount.toLocaleString("en-US")}</dd>
                <dt className="mt-1.5 text-xs font-bold text-white/65">تنتهي خلال أسبوعين</dt>
              </div>
            ) : null}
          </dl>
        </div>
      </header>

      <KnowledgeManager
        items={items}
        activeCount={activeCount}
        activeLimit={billing.plan?.maxActiveKnowledgeItems ?? null}
      />
    </main>
  );
}
