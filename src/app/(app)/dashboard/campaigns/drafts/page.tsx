import { LabelCampaignChat } from "@/components/dashboard/label-campaign-chat";
import { BrandImage } from "@/components/ui/brand-image";

export default async function CampaignDraftsPage({
  searchParams,
}: {
  searchParams: Promise<{ draftId?: string }>;
}) {
  const { draftId } = await searchParams;
  return (
    <div className="space-y-5" dir="rtl">
      <div className="relative overflow-hidden rounded-[28px] border border-border/60">
        <BrandImage name="employeeNightShift" className="absolute inset-0 h-full w-full opacity-45 [border-radius:0]" imgClassName="object-[center_30%]" />
        <div aria-hidden="true" className="absolute inset-0" style={{ backgroundImage: "linear-gradient(270deg, color-mix(in srgb, var(--background) 90%, transparent), color-mix(in srgb, var(--background) 48%, transparent) 58%, color-mix(in srgb, var(--background) 74%, transparent))" }} />
        <div className="relative max-w-2xl p-6 sm:p-8">
          <p className="text-xs font-black text-primary">الحملات</p>
          <h1 className="drvo-hero-title mt-2">المسودات والإرسال</h1>
          <p className="mt-2 text-sm leading-7 text-muted-foreground">
            راجع الرسالة واعتمد نصها، وافحص أرقام المستلمين وموافقاتهم.
            الإرسال يتطلب تأكيدًا أخيرًا ولا يبدأ بمجرد فتح المسودة.
          </p>
        </div>
      </div>
      <LabelCampaignChat initialDraftId={draftId} />
    </div>
  );
}
