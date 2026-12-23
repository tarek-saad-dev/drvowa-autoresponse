import Link from "next/link";
import { redirect } from "next/navigation";

import { KnowledgeGapsPanel } from "@/components/dashboard/knowledge-gaps-panel";
import { resolveActiveBusiness } from "@/lib/tenancy/active-business";
import { requireAuthenticatedUser } from "@/lib/tenancy/require-user";

export default async function KnowledgeGapsPage() {
  const user = await requireAuthenticatedUser();
  const businessId = await resolveActiveBusiness(user.userId, user.activeBusinessId);
  if (!businessId) redirect("/onboarding");

  return (
    <main className="mx-auto w-full max-w-4xl space-y-5 pb-10">
      <Link
        href="/dashboard/knowledge/manage"
        className="inline-flex rounded-xl px-2 py-1 text-sm font-bold text-primary hover:bg-primary/5"
      >
        → العودة لمراجعة المعلومات
      </Link>
      <div>
        <h1 className="text-2xl font-black">فجوات المعرفة وتقرير المالك</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          أسئلة العملاء التي لم يجد لها الموظف إجابة، مرتبة بالأهمية، مع
          مسودات معرفة تعتمدها بنفسك وتقرير أسبوعي يُولّد فقط ولا يُرسل.
        </p>
      </div>
      <KnowledgeGapsPanel />
    </main>
  );
}
