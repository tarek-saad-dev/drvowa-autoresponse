import Link from "next/link";
import { redirect } from "next/navigation";

import { KnowledgeGapsPanel } from "@/components/dashboard/knowledge-gaps-panel";
import { BrandImage } from "@/components/ui/brand-image";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";

export default async function KnowledgeGapsPage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(user.userId, user.activeBusinessId);
  if (!businessId) redirect("/onboarding");

  return (
    <main className="mx-auto w-full max-w-[1080px] space-y-8 pb-10">
      {/* Gaps are opportunities: questions waiting to become knowledge. */}
      <header className="drvo-scene rounded-[1.75rem] shadow-[0_24px_70px_rgb(0_0_0/0.45)]">
        <BrandImage scene name="employeeNightShift" imgClassName="object-[center_30%]" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-brand-ink via-brand-ink/72 to-transparent" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-t from-brand-ink/92 via-transparent to-brand-ink/30" />
        <div className="relative z-10 flex min-h-[280px] flex-col justify-between gap-6 px-5 py-6 sm:px-8 sm:py-8">
          <Link href="/dashboard/knowledge/manage"
            className="inline-flex min-h-11 w-fit items-center rounded-full drvo-glass px-4 text-sm font-black text-white transition hover:bg-white/15">
            العودة لمراجعة المعلومات
          </Link>
          <div className="max-w-2xl">
            <p className="drvo-eyebrow !text-brand-signal">فرص تعليم جديدة</p>
            <h1 className="drvo-hero-headline mt-2">
              أسئلة عملائك اللي لسه من غير إجابة
            </h1>
            <p className="mt-2.5 max-w-xl text-sm leading-7 text-white/78 sm:text-[15px]">
              كل سؤال هنا فرصة: علّم موظفك إجابته مرة واحدة، وهيرد بيها على كل عميل بعد كده.
              المسودات تحت بانتظار اعتمادك، والتقرير الأسبوعي يُولّد فقط ولا يُرسل.
            </p>
          </div>
        </div>
      </header>
      <KnowledgeGapsPanel />
    </main>
  );
}
