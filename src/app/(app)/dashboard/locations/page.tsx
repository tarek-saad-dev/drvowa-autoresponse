import { redirect } from "next/navigation";

import { LocationsManager } from "@/components/dashboard/locations-manager";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";
import { listLocations } from "@/modules/locations/service";

export default async function LocationsPage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(
    user.userId,
    user.activeBusinessId,
  );
  if (!businessId) redirect("/onboarding");

  const locations = await listLocations({ businessId });

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6">
      <header className="relative isolate overflow-hidden rounded-[2rem] border border-white/10 bg-[var(--brand-ink)] text-[var(--brand-white)] shadow-[0_30px_80px_rgb(0_0_0/0.45)]">
        {/* Decorative brand still: the copy over it carries the meaning. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src="/brand/employee-first-day.jpg" alt="" aria-hidden="true"
          className="absolute inset-0 h-full w-full object-cover object-[18%_center] opacity-50" />
        <div aria-hidden="true" className="absolute inset-0 bg-gradient-to-l from-[var(--brand-ink)] via-[var(--brand-ink)]/84 to-[var(--brand-ink)]/30" />
        <div className="relative px-6 py-9 sm:px-9 sm:py-11">
          <p className="inline-flex items-center gap-2 rounded-full border border-[var(--brand-signal)]/35 bg-white/[0.06] px-3 py-1 text-xs font-black text-[var(--brand-signal)] backdrop-blur">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[var(--brand-signal)] shadow-[0_0_12px_var(--brand-signal)]" />
            الفروع والمواقع
          </p>
          <h1 className="mt-4 font-display text-4xl font-black leading-[1.18] sm:text-6xl">خلي بيانات كل فرع واضحة وسهلة</h1>
          <p className="mt-3 max-w-lg text-sm leading-7 text-white/70">ضيف الفروع، أرقام التواصل والعناوين من مكان واحد. خلي التفاصيل التقنية اختيارية، وركز على البيانات اللي الفريق والعملاء محتاجينها.</p>
        </div>
      </header>

      <LocationsManager locations={locations} />
    </div>
  );
}
